#!/usr/bin/env node
// Tests for trueog-wekan-authwatch. Run as root from /:
//   /home/system/.nvm/versions/node/v26.13.0/bin/node /home/system/gitea-upgrade/trueog-wekan-authwatch-test.mjs
// Uses a scratch FerretDB database (wekan_authwatch_test, dropped at the end) through WeKan's own driver and
// MONGO_URL, and a scratch PostgreSQL database (wekan_authwatch_test, dropped at the end) for the psql path.
// The live WeKan and Staff-Auth databases are never written.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const W = await import(path.join(here, 'trueog-wekan-authwatch.mjs'));

let failed = 0, passed = 0;
const ok = (cond, name) => { if (cond) passed++; else { failed++; console.log('FAIL', name); } };

const s = { ...W.settings({}), confirmMs: 20, exempt: [] };
const live = W.mongoUrl('/opt/wekan/wekan.env');
const u = new URL(live);
if (u.pathname.replace(/^\//, '') === 'wekan_authwatch_test') throw new Error('refusing');
u.pathname = '/wekan_authwatch_test';
const { MongoClient } = W.loadMongo('/opt/wekan');
const client = new MongoClient(u.toString(), { serverSelectionTimeoutMS: 5000 });
await client.connect();
const db = client.db();
if (db.databaseName !== 'wekan_authwatch_test') throw new Error('wrong scratch db ' + db.databaseName);
await db.dropDatabase();
const users = db.collection('users');

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const tok = [{ hashedToken: 'x', when: new Date() }];
async function reset(docs) {
  await users.deleteMany({});
  await users.insertMany(docs.map(d => ({ services: { resume: { loginTokens: tok } }, ...d })));
}
const user = (name, n, extra = {}) => ({ _id: name, username: name, services: { oidc: { id: id(n) }, resume: { loginTokens: tok } }, ...extra });
const staffMap = entries => new Map(entries.map(([n, active]) => [id(n), active]));
const nudged = [];
const ctxWith = (staffSeq, over = {}) => {
  let i = 0;
  const notes = [];
  return {
    users, s: over.s || s, write: true, version: '13.06', notes,
    readStaff: async () => { const v = staffSeq[Math.min(i++, staffSeq.length - 1)]; if (v instanceof Error) throw v; return v; },
    note: (k, m) => notes.push(k + ': ' + m), alert: m => notes.push('refused: ' + m),
    nudge: async id => { nudged.push(id); }, ...over,
  };
};
const get = name => users.findOne({ _id: name });

// 1 active, untouched
await reset([user('a', 1), user('b', 2), user('owner', 9)]);
let r = await W.runPass(ctxWith([staffMap([[1, true], [2, true], [9, true]])]));
ok(r.done.length === 0 && !(await get('a')).loginDisabled, 'active accounts untouched');

// 2 deactivated -> locked, tokens cleared, reason set
r = await W.runPass(ctxWith([staffMap([[1, false], [2, true], [9, true]])]));
let a = await get('a');
ok(a.loginDisabled === true && a.loginDisabledReason === 'staff-auth' && a.services.resume.loginTokens.length === 0, 'deactivated -> locked, tokens cleared');
ok((await get('b')).services.resume.loginTokens.length === 1, 'other account keeps its tokens');
ok(a.services.oidc.id === id(1) && a.username === 'a', 'nothing else changed on the locked account');

// 3 reactivated -> unlocked, reason gone
r = await W.runPass(ctxWith([staffMap([[1, true], [2, true], [9, true]])]));
a = await get('a');
ok(a.loginDisabled === false && a.loginDisabledReason === undefined, 'reactivated -> unlocked');

// 4 deleted (missing from Staff-Auth) -> locked
r = await W.runPass(ctxWith([staffMap([[2, true], [9, true]])]));
ok((await get('a')).loginDisabled === true, 'deleted -> locked');

// 5 transient: deactivated on first read, active on the confirming read -> nothing
await reset([user('a', 1), user('b', 2), user('owner', 9)]);
r = await W.runPass(ctxWith([staffMap([[1, false], [2, true], [9, true]]), staffMap([[1, true], [2, true], [9, true]])]));
ok(!(await get('a')).loginDisabled, 'not confirmed -> not locked');

// 6 exempt owner deactivated -> not locked, reported (exempt by Staff-Auth uuid, any username)
s.exempt = [id(9)];
await users.updateOne({ _id: 'owner' }, { $set: { username: 'Renamed' } });
r = await W.runPass(ctxWith([staffMap([[1, true], [2, true], [9, false]])]));
ok(!(await get('owner')).loginDisabled && r.exemptHits.length === 1, 'exempt account never locked');

// 7 disabled by someone else, Staff-Auth active -> stays disabled; deactivated -> untouched
await reset([user('a', 1, { loginDisabled: true, loginDisabledReason: 'inactive' }), user('b', 2, { loginDisabled: true }), user('c', 3)]);
r = await W.runPass(ctxWith([staffMap([[1, true], [2, true], [3, true]])]));
ok((await get('a')).loginDisabled === true && (await get('a')).loginDisabledReason === 'inactive' && (await get('b')).loginDisabled === true, 'other disables never undone');
r = await W.runPass(ctxWith([staffMap([[1, false], [2, true], [3, true]])]));
ok((await get('a')).loginDisabledReason === 'inactive' && (await get('a')).services.resume.loginTokens.length === 1, 'already disabled account untouched');

// 8 mass: three at once -> refused
await reset([user('a', 1), user('b', 2), user('c', 3), user('d', 4), user('owner', 9)]);
let ctx = ctxWith([staffMap([[4, true], [9, true]])]);
r = await W.runPass(ctx);
ok(r.refused && !(await get('a')).loginDisabled && !(await get('c')).loginDisabled && ctx.notes.some(n => n.startsWith('refused')), 'three at once refused');

// 9 every lockable account (2 of 2) -> refused; 1 of 2 -> allowed
await reset([user('a', 1), user('b', 2), user('owner', 9)]);
r = await W.runPass(ctxWith([staffMap([[9, true], [5, true]])]));
ok(r.refused && !(await get('a')).loginDisabled, 'every lockable account refused');
r = await W.runPass(ctxWith([staffMap([[1, true], [9, true]])]));
ok((await get('b')).loginDisabled === true && !r.refused, 'one of two allowed');

// 10 read error -> throws, nothing changed
await reset([user('a', 1), user('b', 2)]);
let threw = false;
try { await W.runPass(ctxWith([new Error('db down')])); } catch { threw = true; }
ok(threw && !(await get('a')).loginDisabled, 'read error changes nothing');
threw = false;
try { await W.runPass(ctxWith([staffMap([[1, false], [2, true]]), new Error('db down')])); } catch { threw = true; }
ok(threw && !(await get('a')).loginDisabled, 'error on the confirming read changes nothing');

// 11 unreviewed WeKan version -> watch only
ctx = ctxWith([staffMap([[1, false], [2, true]])], { version: '13.99' });
r = await W.runPass(ctx);
ok(!(await get('a')).loginDisabled && ctx.notes.some(n => n.startsWith('unreviewed')), 'unreviewed version watches only');
ctx = ctxWith([staffMap([[1, false], [2, true]])], { version: null });
r = await W.runPass(ctx);
ok(!(await get('a')).loginDisabled, 'unknown version watches only');

// 12 --check style (write false) -> nothing written
r = await W.runPass(ctxWith([staffMap([[1, false], [2, true]])], { write: false }));
ok(r.lock.length === 1 && !(await get('a')).loginDisabled, 'dry run writes nothing');

// 13 accounts without Staff-Auth link or with a malformed id are ignored
await reset([{ _id: 'local', username: 'local' }, { _id: 'bad', username: 'bad', services: { oidc: { id: 'not-a-uuid' } } }, user('a', 1), user('b', 2)]);
r = await W.runPass(ctxWith([staffMap([[1, true], [2, true]])]));
ok(!(await get('local')).loginDisabled && !(await get('bad')).loginDisabled && r.linked === 2, 'unlinked and malformed ignored');

// 14 upper-case uuid in WeKan matches Staff-Auth's lower-case
await reset([user('a', 1), user('b', 2)]);
await users.updateOne({ _id: 'a' }, { $set: { 'services.oidc.id': id(1).toUpperCase() } });
r = await W.runPass(ctxWith([staffMap([[1, true], [2, true]])]));
ok(!(await get('a')).loginDisabled, 'upper-case id treated as the same subject');

// 18 nudge: called once per lock, never for unlocks; its failure keeps the lock
await reset([user('a', 1), user('b', 2), user('owner', 9)]);
nudged.length = 0;
r = await W.runPass(ctxWith([staffMap([[1, false], [2, true], [9, true]])]));
ok(nudged.length === 1 && nudged[0] === 'a', 'nudge called for the locked account');
r = await W.runPass(ctxWith([staffMap([[1, true], [2, true], [9, true]])]));
ok(nudged.length === 1, 'no nudge on unlock');
a = await get('a');
ok(a.inactivityClockStart instanceof Date, 'unlock restarts the inactivity clock');
r = await W.runPass(ctxWith([staffMap([[1, false], [2, true], [9, true]])], { nudge: async () => { throw new Error('HTTP 500'); } }));
ok((await get('a')).loginDisabled === true && r.done.length === 1, 'failed nudge keeps the lock');
r = await W.runPass(ctxWith([staffMap([[1, true], [2, true], [9, true]])], { nudge: null }));
ok((await get('a')).loginDisabled === false, 'works without a nudge');

// 19 mass-lock override file
await reset([user('a', 1), user('b', 2), user('c', 3), user('owner', 9)]);
r = await W.runPass(ctxWith([staffMap([[9, true]])], { allowMass: () => true }));
ok(!r.refused && (await get('a')).loginDisabled && (await get('c')).loginDisabled, 'override lets a mass lock through');

// 20 clean() blanks connection strings and long tokens
ok(!W.clean(new Error('connect mongodb://' + 'u:p' + '@h:1/db failed')).includes('u:' + 'p') && !W.clean('x ' + 'A'.repeat(40)).includes('AAAA'), 'clean redacts');

// 21 the password-less bot on the scratch database (no REST here)
await users.deleteMany({});
const botId = await W.provisionBot(users);
let bot = await users.findOne({ _id: botId });
ok(bot.isAdmin === true && bot.trueogLockBot === true && !bot.services.password && bot.loginDisabled === false, 'bot: admin, marked, no password');
const tk = await W.mintBotToken(users);
bot = await users.findOne({ _id: botId });
const sha64 = (await import('node:crypto')).createHash('sha256').update(tk).digest('base64');
ok(bot.services.resume.loginTokens.length === 1 && bot.services.resume.loginTokens[0].hashedToken === sha64, 'minted token stored as Meteor hashes it');
const tk2 = await W.mintBotToken(users);
bot = await users.findOne({ _id: botId });
ok(tk2 !== tk && bot.services.resume.loginTokens.length === 1, 'a new token replaces the old one');
await users.updateOne({ _id: botId }, { $set: { loginDisabled: true, 'services.password': { bcrypt: 'x' } } });
threw = false; try { await W.mintBotToken(users); } catch { threw = true; } ok(threw, 'no token for a disabled bot');
ok(await W.provisionBot(users) === botId, 'reprovision keeps the account');
bot = await users.findOne({ _id: botId });
ok(bot.loginDisabled === false && !bot.services.password && bot.services.resume.loginTokens.length === 0, 'reprovision re-enables, drops any password and tokens');
await users.deleteOne({ _id: botId });
await users.insertOne({ _id: 'imposter', username: W.BOT_USERNAME, isAdmin: true, profile: { trueogLockBot: true } });
threw = false; try { await W.provisionBot(users); } catch { threw = true; } ok(threw, 'refuses an account it did not make');
threw = false; try { await W.mintBotToken(users); } catch { threw = true; } ok(threw, 'no token for an account it did not make');
ok(await W.removeBot(users) === 0 && await users.findOne({ _id: 'imposter' }), 'remove leaves a foreign account alone');
await users.deleteOne({ _id: 'imposter' });
await W.provisionBot(users);
ok(await W.removeBot(users) === 1 && !(await users.findOne({ username: W.BOT_USERNAME })), 'remove deletes the bot');

// 22 sign-out: inactive Staff-Auth token ends WeKan sessions (not a lock); fresh sign-in wins; errors change nothing
await users.deleteMany({});
const withTok = (name, n, token, extra = {}) => ({ _id: name, username: name,
  services: { oidc: { id: id(n), ...(token ? { accessToken: token } : {}) }, resume: { loginTokens: tok } }, ...extra });
await users.insertMany([withTok('a', 1, 'T-a'), withTok('b', 2, 'T-b'), withTok('nt', 3, null),
  withTok('off', 4, 'T-off', { loginDisabled: true }), { _id: 'local', username: 'local', services: { resume: { loginTokens: tok } } },
  { ...withTok('idle', 5, 'T-idle'), services: { oidc: { id: id(5), accessToken: 'T-idle' }, resume: { loginTokens: [] } } }]);
const activeSet = new Set(['T-b']);
const soCtx = (over = {}) => ({ users, s, write: true, version: '13.06', isActive: async tk => activeSet.has(tk), ...over });
let so = await W.runSignOutPass(soCtx());
const tokensOf = async n => (await get(n)).services.resume.loginTokens.length;
ok(so.signedOut.sort().join() === 'a,nt', 'signs out inactive-token and no-token accounts');
ok(await tokensOf('a') === 0 && await tokensOf('nt') === 0 && (await get('a')).loginDisabled !== true, 'sessions cleared, account not disabled');
ok(await tokensOf('b') === 1 && await tokensOf('off') === 1 && await tokensOf('local') === 1, 'active, disabled and unlinked accounts untouched');
ok((await get('a')).services.oidc.accessToken === 'T-a', 'stored token kept');
// a fresh sign-in between the look and the write wins
await users.updateOne({ _id: 'a' }, { $set: { 'services.resume.loginTokens': tok } });
let calls = 0;
so = await W.runSignOutPass(soCtx({ isActive: async tk => { calls++; if (calls === 2) await users.updateOne({ _id: 'a' }, { $set: { 'services.oidc.accessToken': 'T-new' } }); return tk === 'T-new' || activeSet.has(tk); } }));
ok(await tokensOf('a') === 1, 'fresh sign-in during the check is not signed out');
// introspection error: nothing changes
await users.updateOne({ _id: 'a' }, { $set: { 'services.oidc.accessToken': 'T-a' } });
threw = false; try { await W.runSignOutPass(soCtx({ isActive: async () => { throw new Error('hydra down'); } })); } catch { threw = true; }
ok(threw && await tokensOf('a') === 1, 'Hydra error changes nothing');
// not confirmed on the second look (became active again): nothing
let flip = 0;
so = await W.runSignOutPass(soCtx({ isActive: async tk => tk === 'T-a' ? (flip++ > 0) : activeSet.has(tk) }));
ok(await tokensOf('a') === 1, 'not confirmed -> not signed out');
// dry run and unreviewed version write nothing
so = await W.runSignOutPass(soCtx({ write: false }));
ok(so.candidates.length === 1 && await tokensOf('a') === 1, 'dry run writes nothing');
so = await W.runSignOutPass(soCtx({ version: '13.99' }));
ok(await tokensOf('a') === 1, 'unreviewed version writes nothing');
// introspect() against a stand-in Hydra
const http = await import('node:http');
const srv = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => {
  const tk = new URLSearchParams(b).get('token');
  if (tk === 'boom') { res.writeHead(500); return res.end('x'); }
  res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(tk === 'odd' ? {} : { active: tk === 'good' })); }); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const hs = { ...s, hydraAdmin: 'http://127.0.0.1:' + srv.address().port };
ok(await W.introspect(hs, 'good') === true && await W.introspect(hs, 'bad') === false, 'introspect active/inactive');
for (const bad of ['boom', 'odd']) { threw = false; try { await W.introspect(hs, bad); } catch { threw = true; } ok(threw, 'introspect throws on ' + bad); }
srv.close();

// 15 parseStaff
ok(W.parseStaff(`${id(1)}\tf\n${id(2)}\tt\n`).get(id(2)) === false, 'parseStaff t/f');
{ const ps = W.parseStaff(`${id(1)}\tf\tDEVELOPER\n${id(2)}\tt\tHELPER\n${id(3)}\tf\tadmin;\n`, true);
  ok(ps.get(id(2)) === false && ps.roles.get(id(1)) === 'DEVELOPER' && ps.roles.get(id(2)) === 'HELPER', 'parseStaff with roles');
  ok(ps.get(id(3)) === true && ps.roles.get(id(3)) === null, 'parseStaff: a malformed role reads as null, never throws'); }
for (const [bad, name, roles] of [['', 'empty'], [`${id(1)}\tx\n`, 'bad flag'], [`nope\tf\n`, 'bad uuid'],
  [`${id(1)}\tf\textra\n`, 'extra column'], [`${id(1)}\tf\n`, 'missing role column', true], [`${id(1)}\tx\tADMIN\n`, 'bad flag with roles', true]]) {
  let t = false; try { W.parseStaff(bad, roles); } catch { t = true; } ok(t, 'parseStaff rejects ' + name);
}

// 16 mongoUrl parsing
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wauth-'));
const envf = path.join(tmp, 'e');
for (const [text, want] of [["export MONGO_URL='mongodb://x/y'\n", 'mongodb://x/y'], ['export MONGO_URL="mongodb://x/z"\n', 'mongodb://x/z'], ['export MONGO_URL=mongodb://x/w\n', 'mongodb://x/w']]) {
  fs.writeFileSync(envf, '# c\nexport A=1\n' + text); ok(W.mongoUrl(envf) === want, 'mongoUrl ' + want);
}
fs.writeFileSync(envf, 'export MONGO_URL=http://x\n'); { let t = false; try { W.mongoUrl(envf); } catch { t = true; } ok(t, 'mongoUrl rejects non-mongodb'); }

// 18 staff team: Admins and Developers get the team and its boards by WeKan's own grantedBy rules (#4178)
{
  const teamsC = db.collection('team'), boardsC = db.collection('boards');
  await teamsC.deleteMany({}); await boardsC.deleteMany({});
  await teamsC.insertOne({ _id: 'T', teamDisplayName: 'TrueOG Developers' });
  const direct = (uid, extra = {}) => ({ userId: uid, isAdmin: false, isActive: true, isNoComments: false, isCommentOnly: false, isWorker: false, ...extra });
  const shared = { teams: [{ teamId: 'T', isActive: true }] };
  await boardsC.insertMany([
    { _id: 'B1', title: 'shared', ...shared, members: [direct('admin', { isAdmin: true }), direct('byhand')] },
    { _id: 'B2', title: 'share off', teams: [{ teamId: 'T', isActive: false }], members: [] },
    { _id: 'B3', title: 'archived', archived: true, ...shared, members: [] },
    { _id: 'B4', title: 'not shared', members: [] },
    { _id: 'B5', title: 'template', type: 'template-board', ...shared, members: [] },
  ]);
  const inT = { teams: [{ teamId: 'T', teamDisplayName: 'TrueOG Developers' }] };
  await reset([user('dev', 1), user('helper', 2), user('admin', 3, inT), user('byhand', 4, inT), user('odd', 5)]);
  const roles = entries => { const m = new Map(entries.map(([n, a]) => [id(n), a])); m.roles = new Map(entries.map(([n, , r]) => [id(n), r])); return m; };
  const base = [[1, true, 'DEVELOPER'], [2, true, 'HELPER'], [3, true, 'ADMIN'], [4, true, 'DEVELOPER'], [5, true, null]];
  const demoted = [[1, true, 'HELPER'], ...base.slice(1)];
  const devOnly = { ...s, teams: [{ name: 'TrueOG Developers', roles: ['ADMIN', 'DEVELOPER'] }] };
  const tctx = (seq, over = {}) => ctxWith([], { s: devOnly, teams: teamsC, boards: boardsC, readStaffRoles: (() => { let i = 0; return async () => seq[Math.min(i++, seq.length - 1)]; })(), ...over });
  const recorded = async n => W.recordedTeams(await get(n)).map(r => r.teamId);
  const entry = async (b, n) => ((await boardsC.findOne({ _id: b })).members || []).find(m => m.userId === n);
  const inTeam = async n => ((await get(n)).teams || []).some(t => t.teamId === 'T');
  const g = ['team:T'];

  let t = await W.runTeamPass(tctx([roles(base)]));
  let e = await entry('B1', 'dev');
  ok(await inTeam('dev') && e && e.isActive === true && JSON.stringify(e.grantedBy) === JSON.stringify(g) && e.isAdmin === false, 'team: developer gets the team and a team-derived entry');
  ok(!(await entry('B2', 'dev')) && !(await entry('B3', 'dev')) && !(await entry('B4', 'dev')) && !(await entry('B5', 'dev')), 'team: not boards with the share off, archived, not shared or templates');
  ok(JSON.stringify((await get('dev')).trueogTeamSync?.teams) === JSON.stringify([{ teamId: 'T', name: 'TrueOG Developers' }]), 'team: the team this service gave is recorded with its name');
  ok(!(await inTeam('helper')) && !(await entry('B1', 'helper')), 'team: helper gets nothing');
  ok(!(await entry('B1', 'byhand')).grantedBy && !(await entry('B1', 'admin')).grantedBy && (await recorded('byhand')).length === 0, 'team: direct entries and hand-given team untouched');
  ok(!(await inTeam('odd')) && !(await entry('B1', 'odd')), 'team: an unreadable role gets nothing');
  t = await W.runTeamPass(tctx([roles(base)]));
  ok(t.done.length === 0, 'team: second pass changes nothing');
  t = await W.runTeamPass(tctx([roles(demoted), roles(base)]));
  ok(t.done.length === 0 && await inTeam('dev'), 'team: reads that disagree change nothing');

  // a board shared after the grant (WeKan's setBoardTeams adds team members the same way), then demotion
  await boardsC.insertOne({ _id: 'B6', title: 'later', ...shared, members: [] });
  await W.runTeamPass(tctx([roles(base)]));
  ok((await entry('B6', 'dev'))?.isActive === true, 'team: a board shared later is given too');
  t = await W.runTeamPass(tctx([roles(demoted)]));
  ok(!(await inTeam('dev')) && (await recorded('dev')).length === 0, 'team: demotion takes the team back');
  for (const b of ['B1', 'B6']) { e = await entry(b, 'dev'); ok(e && e.isActive === false && Array.isArray(e.grantedBy) && e.grantedBy.length === 0, `team: demotion deactivates the team-derived entry on ${b}`); }
  ok(await inTeam('byhand') && (await entry('B1', 'byhand')).isActive === true, 'team: hand-given team and direct entries stay');
  t = await W.runTeamPass(tctx([roles([...base.slice(0, 3), [4, true, 'HELPER'], base[4]])]));
  ok(await inTeam('byhand') && (await entry('B1', 'byhand')).isActive === true, 'team: a demoted person whose team was given by hand keeps it');

  // re-promotion reactivates; a board admin's re-add by hand (direct) survives the next demotion; a board admin stays
  await W.runTeamPass(tctx([roles(base)]));
  ok((await entry('B1', 'dev')).isActive === true && (await entry('B6', 'dev')).isActive === true && await inTeam('dev'), 'team: re-promotion reactivates the entries');
  await boardsC.updateOne({ _id: 'B1', 'members.userId': 'dev' }, { $set: { 'members.$.isActive': false }, $unset: { 'members.$.grantedBy': '' } });
  await boardsC.updateOne({ _id: 'B1', 'members.userId': 'dev' }, { $set: { 'members.$.isActive': true } });
  await boardsC.updateOne({ _id: 'B6', 'members.userId': 'dev' }, { $set: { 'members.$.isAdmin': true } });
  await W.runTeamPass(tctx([roles(demoted)]));
  e = await entry('B1', 'dev'); ok(e.isActive === true && !e.grantedBy, 'team: a membership a board admin gave by hand stays after demotion');
  e = await entry('B6', 'dev'); ok(e.isActive === true && e.isAdmin === true && e.grantedBy === undefined, 'team: a board admin stays, now direct');

  // locked -> taken back; malformed role -> left alone; unreviewed / --check write nothing
  await W.runTeamPass(tctx([roles(base)]));
  await users.updateOne({ _id: 'dev' }, { $set: { loginDisabled: true } });
  await W.runTeamPass(tctx([roles(base)]));
  ok(!(await inTeam('dev')), 'team: a locked account loses the team this service gave');
  await users.updateOne({ _id: 'dev' }, { $unset: { loginDisabled: '' } });
  await W.runTeamPass(tctx([roles(base)]));
  t = await W.runTeamPass(tctx([roles([[1, true, null], ...base.slice(1)])]));
  ok(t.done.length === 0 && await inTeam('dev'), 'team: an unreadable role takes nothing back');
  t = await W.runTeamPass(tctx([roles(demoted)], { version: '13.99' }));
  ok(t.done.length === 0 && await inTeam('dev'), 'team: unreviewed WeKan only watches');
  t = await W.runTeamPass(tctx([roles(demoted)], { write: false }));
  ok(t.takeBack.length === 1 && t.done.length === 0 && await inTeam('dev'), 'team: --check writes nothing');

  // an entry switched off while it still has the grant (WeKan's REST removal) stays off
  await W.runTeamPass(tctx([roles(base)]));
  await boardsC.updateOne({ _id: 'B1', 'members.userId': 'dev' }, { $set: { 'members.$.isActive': false, 'members.$.grantedBy': ['team:T'] } });
  await W.runTeamPass(tctx([roles(base)]));
  ok((await entry('B1', 'dev')).isActive === false, 'team: a removal that kept the grant is not undone');
  // pullGrant: another team still grants the entry -> it stays active without this team's grant
  await boardsC.updateOne({ _id: 'B1', 'members.userId': 'dev' }, { $set: { 'members.$.isActive': true, 'members.$.grantedBy': ['team:T', 'team:X'] } });
  await W.runTeamPass(tctx([roles(demoted)]));
  e = await entry('B1', 'dev'); ok(e.isActive === true && JSON.stringify(e.grantedBy) === '["team:X"]', 'team: take-back pulls only this grant when another team also gives the entry');
  // a team from before 2026-12-14 (trueogTeamSync.teamId) that no configured team has is taken back
  await users.updateOne({ _id: 'dev' }, { $set: { trueogTeamSync: { teamId: 'OLD' }, teams: [{ teamId: 'OLD', teamDisplayName: 'Old' }] } });
  await boardsC.updateOne({ _id: 'B4' }, { $push: { members: { userId: 'dev', isAdmin: false, isActive: true, grantedBy: ['team:OLD'] } } });
  await W.runTeamPass(tctx([roles(base)]));
  ok(!((await get('dev')).teams || []).some(t => t.teamId === 'OLD') && (await entry('B4', 'dev')).isActive === false, 'team: a recorded team no configured team accounts for is taken back');
  ok(await inTeam('dev') && JSON.stringify(await recorded('dev')) === '["T"]', 'team: and the configured team is given');
  // the configured team recreated under a new id: the old one goes first, then the new one is given
  await users.updateOne({ _id: 'dev' }, { $set: { trueogTeamSync: { teams: [{ teamId: 'OLD', name: 'TrueOG Developers' }] }, teams: [{ teamId: 'OLD', teamDisplayName: 'TrueOG Developers' }] } });
  await boardsC.updateOne({ _id: 'B4', 'members.userId': 'dev' }, { $set: { 'members.$.isActive': true, 'members.$.grantedBy': ['team:OLD'] } });
  await W.runTeamPass(tctx([roles(base)]));
  ok(!((await get('dev')).teams || []).some(t => t.teamId === 'OLD') && (await entry('B4', 'dev')).isActive === false && !(await inTeam('dev')), 'team: an old id of a configured team goes first');
  await W.runTeamPass(tctx([roles(base)]));
  ok(await inTeam('dev') && JSON.stringify(await recorded('dev')) === '["T"]', 'team: then the configured team is given');
  // a record from before 2026-12-14 for the configured team still counts, and is taken back on demotion
  await users.updateOne({ _id: 'dev' }, { $set: { trueogTeamSync: { teamId: 'T' } } });
  t = await W.runTeamPass(tctx([roles(base)]));
  ok(t.done.length === 0 && t.takeBack.length === 0, 'team: an old-style record of the configured team changes nothing');
  await W.runTeamPass(tctx([roles(demoted)]));
  ok(!(await inTeam('dev')) && (await recorded('dev')).length === 0, 'team: an old-style record is taken back on demotion');
  await W.runTeamPass(tctx([roles(base)]));
  // mass take-back refused and alerted, unless allowed
  for (const n of ['helper', 'odd']) await users.updateOne({ _id: n }, { $set: { trueogTeamSync: { teamId: 'T' }, teams: inT.teams } });
  const massNotes = [];
  const allNo = [[1, true, 'HELPER'], [2, true, 'HELPER'], [3, true, 'ADMIN'], [4, true, 'DEVELOPER'], [5, true, 'HELPER']];
  t = await W.runTeamPass(tctx([roles(allNo)], { alert: (m, k) => massNotes.push(k + ' ' + m) }));
  ok(massNotes.some(m => m.startsWith('team-mass NOT taking the team back from 3')) && await inTeam('dev') && await inTeam('helper'), 'team: a mass take-back is refused and alerted');
  t = await W.runTeamPass(tctx([roles(allNo)], { allowMass: () => true }));
  ok(!(await inTeam('dev')) && !(await inTeam('helper')) && !(await inTeam('odd')), 'team: allowed by the operator, it goes ahead');
  await W.runTeamPass(tctx([roles(base)]));

  // the team renamed away while someone holds it from this service: alert, and taking back still works by its id
  await teamsC.updateOne({ _id: 'T' }, { $set: { teamDisplayName: 'Renamed' } });
  const notes = [];
  t = await W.runTeamPass(tctx([roles(demoted)], { alert: m => notes.push(m) }));
  ok(notes.some(m => m.includes('not found while 1 accounts')) && !(await inTeam('dev')), 'team: missing team alerts, take-back continues by recorded id');
  await teamsC.updateOne({ _id: 'T' }, { $set: { teamDisplayName: 'TrueOG Developers' } });
}

// 19 several teams, each with its own roles: Moderators edit the main board, Developers also get theirs
{
  const teamsC = db.collection('team'), boardsC = db.collection('boards');
  await teamsC.deleteMany({}); await boardsC.deleteMany({});
  await teamsC.insertMany([{ _id: 'D', teamDisplayName: 'TrueOG Developers' }, { _id: 'M', teamDisplayName: 'TrueOG Moderators' }]);
  await boardsC.insertMany([
    { _id: 'K', title: 'Kanban', teams: [{ teamId: 'M', isActive: true }], members: [] },
    { _id: 'DB', title: 'DiamondBank-OG', teams: [{ teamId: 'D', isActive: true }], members: [] },
  ]);
  await reset([user('mod', 1), user('dev', 2), user('helper', 3)]);
  const roles = entries => { const m = new Map(entries.map(([n, a]) => [id(n), a])); m.roles = new Map(entries.map(([n, , r]) => [id(n), r])); return m; };
  const two = { ...s, teams: W.parseTeams('TrueOG Developers=ADMIN,DEVELOPER;TrueOG Moderators=ADMIN,DEVELOPER,MODERATOR') };
  const tctx = seq => ctxWith([], { s: two, teams: teamsC, boards: boardsC, readStaffRoles: (() => { let i = 0; return async () => seq[Math.min(i++, seq.length - 1)]; })() });
  const on = async (b, n) => ((await boardsC.findOne({ _id: b })).members || []).find(m => m.userId === n)?.isActive === true;
  const teamsOf = async n => ((await get(n)).teams || []).map(t => t.teamId).sort().join(',');
  const base = [[1, true, 'MODERATOR'], [2, true, 'DEVELOPER'], [3, true, 'HELPER']];
  await W.runTeamPass(tctx([roles(base)]));
  ok(await on('K', 'mod') && !(await on('DB', 'mod')) && await teamsOf('mod') === 'M', 'teams: a moderator edits the main board only');
  ok(await on('K', 'dev') && await on('DB', 'dev') && await teamsOf('dev') === 'D,M', 'teams: a developer gets both teams and boards');
  ok(!(await on('K', 'helper')) && await teamsOf('helper') === '', 'teams: a helper gets neither');
  const t2 = await W.runTeamPass(tctx([roles(base)]));
  ok(t2.done.length === 0, 'teams: second pass changes nothing');
  await W.runTeamPass(tctx([roles([[1, true, 'MODERATOR'], [2, true, 'MODERATOR'], [3, true, 'HELPER']])]));
  ok(await on('K', 'dev') && !(await on('DB', 'dev')) && await teamsOf('dev') === 'M', 'teams: developer to moderator keeps the main board, loses the other');
  await W.runTeamPass(tctx([roles([[1, true, 'HELPER'], [2, true, 'MODERATOR'], [3, true, 'MODERATOR']])]));
  ok(!(await on('K', 'mod')) && await teamsOf('mod') === '' && await on('K', 'helper'), 'teams: moderator to helper loses the main board; helper to moderator gets it');
  // two developers demoted at once lose four teams: the mass guard counts accounts (limit 2), so it goes ahead
  await W.runTeamPass(tctx([roles([[1, true, 'DEVELOPER'], [2, true, 'DEVELOPER'], [3, true, 'HELPER']])]));
  ok(await teamsOf('mod') === 'D,M' && await teamsOf('dev') === 'D,M', 'teams: two developers set up');
  const notes2 = [];
  await W.runTeamPass({ ...tctx([roles([[1, true, 'HELPER'], [2, true, 'HELPER'], [3, true, 'HELPER']])]), alert: m => notes2.push(m) });
  ok(!notes2.length && await teamsOf('mod') === '' && await teamsOf('dev') === '', 'teams: demoting two developers takes back all four teams');
  ok(JSON.stringify(W.parseTeams('A=X;B = Y, Z')) === '[{"name":"A","roles":["X"]},{"name":"B","roles":["Y","Z"]}]', 'parseTeams');
  for (const bad of ['A', ' =X', '', ' ; ', 'A=X;A=Y']) { let threw = false; try { W.parseTeams(bad); } catch { threw = true; } ok(threw, `parseTeams refuses "${bad}"`); }
  await teamsC.deleteMany({}); await boardsC.deleteMany({});
}

if (process.getuid() === 0) {
// 17 real psql path against a scratch PostgreSQL database
const pg = (sql, db = 'postgres') => spawnSync('/usr/sbin/runuser', ['-u', 'postgres', '--', '/usr/bin/psql', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-d', db, '-c', sql], { encoding: 'utf8' });
pg('drop database if exists wekan_authwatch_test');
ok(pg('create database wekan_authwatch_test').status === 0, 'scratch pg created');
pg(`create table users (id serial, uuid uuid not null, deactivated boolean not null, role text not null, totp_secret text); insert into users (uuid, deactivated, role, totp_secret) values ('${id(1)}', false, 'DEVELOPER', 'S'), ('${id(2)}', true, 'HELPER', 'S')`, 'wekan_authwatch_test');
const wrapper = path.join(tmp, 'psql');
fs.writeFileSync(wrapper, '#!/bin/sh\nexec /usr/sbin/runuser -u postgres -- /usr/bin/psql "$@"\n', { mode: 0o755 });
const ps = { ...s, psql: wrapper, pgConninfo: 'dbname=wekan_authwatch_test' };
const staff = await W.readStaffViaPsql(ps);
ok(staff.get(id(1)) === true && staff.get(id(2)) === false && staff.size === 2 && !staff.roles, 'psql read (no role column)');
pg(`insert into users (uuid, deactivated, role) values ('${id(3)}', false, 'lower;case')`, 'wekan_authwatch_test');
ok((await W.readStaffViaPsql(ps)).get(id(3)) === true, 'psql read for locking ignores a malformed role');
const staffR = await W.readStaffViaPsql(ps, true);
ok(staffR.roles.get(id(1)) === 'DEVELOPER' && staffR.roles.get(id(3)) === null, 'psql read with roles');
threw = false; try { await W.readStaffViaPsql({ ...ps, pgConninfo: 'dbname=does_not_exist_x' }); } catch { threw = true; } ok(threw, 'psql error throws');
pg('delete from users', 'wekan_authwatch_test');
threw = false; try { await W.readStaffViaPsql(ps); } catch { threw = true; } ok(threw, 'empty Staff-Auth throws');
// column grant: a role with SELECT on uuid, deactivated, role only can run the query but not read totp_secret
pg(`drop role if exists wekan_authwatch_t; create role wekan_authwatch_t; grant select (uuid, deactivated, role) on users to wekan_authwatch_t; insert into users (uuid, deactivated, role) values ('${id(1)}', false, 'ADMIN')`, 'wekan_authwatch_test');
ok(pg('set role wekan_authwatch_t; select uuid, deactivated, role from users', 'wekan_authwatch_test').status === 0, 'column grant allows the query');
ok(pg('set role wekan_authwatch_t; select totp_secret from users', 'wekan_authwatch_test').status !== 0, 'column grant hides other columns');
pg('drop database wekan_authwatch_test'); pg('drop role wekan_authwatch_t');

} else {
  console.log('psql section skipped (needs root for scratch PostgreSQL)');
}

await db.dropDatabase();
await client.close();
fs.rmSync(tmp, { recursive: true });
console.log(`${passed}/${passed + failed} passed`);
process.exit(failed ? 1 : 0);
