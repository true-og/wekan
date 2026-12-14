#!/usr/bin/env node
// Creates a WeKan team if it does not exist and shares a board with it, as WeKan's admin panel and board sidebar do.
// Safe to re-run. Board members come from trueog-wekan-authwatch, by the team's Staff-Auth roles (TRUEOG_WEKAN_AUTHWATCH_TEAMS).
// Run as system (WeKan's and trueog-wekan-authwatch's user), never as root, with WeKan's Node:
//   $(sed -n 's/^node="\(.*\)"$/\1/p' /etc/conf.d/wekan) wekan-share-board-with-team.mjs "<team>" "<board title>" ["<description>"]
import { randomInt } from 'node:crypto';
import * as aw from './trueog-wekan-authwatch.mjs';

const [teamName, boardTitle, desc] = process.argv.slice(2);
if (process.getuid() === 0) { console.error('run this as system, not root (it loads WeKan\'s code)'); process.exit(2); }
if (!teamName || !boardTitle) { console.error('usage: wekan-share-board-with-team.mjs "<team>" "<board title>" ["<description>"]'); process.exit(2); }
const ID = '23456789ABCDEFGHJKLMNPQRSTWXYZabcdefghijkmnopqrstuvwxyz';
const s = aw.settings(process.env);
const { MongoClient } = aw.loadMongo(s.wekanHome);
const client = new MongoClient(aw.mongoUrl(s.envFile));
try {
  await client.connect();
  const db = client.db();
  const boards = await db.collection('boards').find({ title: boardTitle, archived: { $ne: true } }, { projection: { teams: 1 } }).toArray();
  if (boards.length !== 1) throw new Error(`expected one unarchived board titled "${boardTitle}", found ${boards.length}`);
  let team = await db.collection('team').findOne({ teamDisplayName: teamName });
  if (!team) {
    const now = new Date();
    team = { _id: Array.from({ length: 17 }, () => ID[randomInt(ID.length)]).join(''), teamDisplayName: teamName,
      teamDesc: desc || teamName, teamShortName: teamName.replace(/^TrueOG /, ''), teamWebsite: 'https://github.com/true-og/',
      teamIsActive: true, createdAt: now, modifiedAt: now };
    await db.collection('team').insertOne(team);
    console.log(`created WeKan team "${teamName}" (${team._id})`);
  } else console.log(`WeKan team "${teamName}" exists (${team._id})`);
  const share = (boards[0].teams || []).find(t => t && t.teamId === team._id);
  if (share && share.isActive !== true) throw new Error(`board "${boardTitle}" is shared with "${teamName}" but the share is off: switch it on in the board's Teams settings`);
  if (share) console.log(`board "${boardTitle}" was already shared with it`);
  else {
    const r = await db.collection('boards').updateOne({ _id: boards[0]._id, 'teams.teamId': { $ne: team._id } },
      { $push: { teams: { teamId: team._id, teamDisplayName: team.teamDisplayName, isActive: true } } });
    if (r.modifiedCount !== 1) throw new Error(`board "${boardTitle}" changed meanwhile: run this again`);
    console.log(`shared board "${boardTitle}" with it`);
  }
  console.log('WEKAN_SHARE_OK');
} finally { await client.close(); }
