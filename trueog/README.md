# TrueOG deployment of WeKan (todo.true-og.net)

How TrueOG runs this fork: Dockerless, under OpenRC, on FerretDB 2.7 over PostgreSQL 17, behind nginx and
Cloudflare, with sign-in only through Staff-Auth (TrueOG's Ory Hydra OpenID Connect provider). Nothing here holds
a secret: values that are secret on the server appear as `<placeholders>`. The working copies live on the server in
`/home/system/gitea-upgrade` (scripts) and `/opt/wekan`, `/etc` (configuration); this folder records them.

| Path | Live location | What it is |
| --- | --- | --- |
| `wekan.env.example` | `/opt/wekan/wekan.env` | Environment, sourced by the OpenRC script. Secrets replaced. |
| `openrc/wekan.initd`, `openrc/wekan.confd` | `/etc/init.d/wekan`, `/etc/conf.d/wekan` | Service; `node=` picks the Node version (26 since WeKan 13.06). |
| `nginx/wekan.conf` | `/etc/nginx/sites-available/wekan.conf` | Reverse proxy; injects the sign-in-page style and script (below). |
| `nginx/trueog-signed-out.js` | `/var/www/trueog-wekan/signed-out.js` (served at `/trueog-signed-out.js`) | Sign-in on request from the Staff-Auth panel and the "Signed out of Staff-Auth" message (below). |
| `nginx/trueog-logo.png` | `/var/www/trueog-wekan/trueog-logo.png` (served at `/trueog-logo.png`) | The TrueOG logo Gitea's landing page shows, for WeKan's sign-in page. |
| `authwatch/` | `/usr/local/sbin/trueog-wekan-authwatch.mjs`, `/etc/init.d/trueog-wekan-authwatch`, `/etc/logrotate.d/` | Locks and signs out WeKan accounts when their Staff-Auth sign-in ends; gives staff their teams' boards by Staff-Auth role. Installed by `install-wekan-authwatch.sh`; tests in `trueog-wekan-authwatch-test.mjs`. |
| `upgrade/` | `/home/system/gitea-upgrade` | `upgrade-wekan.sh` (step-by-step upgrades with verified backups) and its helpers; `wekan-patch-13.06.py` applies TrueOG's patches to the compiled release. |

## Sign-in (since 2026-11-11)

- **Staff-Auth only.** Hydra client "TrueOG WeKan" (authorization code, scopes `openid profile email`,
  `client_secret_post`, access tokens 2160 h). `OAUTH2_*` in the environment; `OAUTH2_ID_MAP=sub`, so a WeKan
  account is linked to a Staff-Auth account by `services.oidc.id` = Staff-Auth's user uuid. Any active Staff-Auth
  account may sign in; the first sign-in creates the WeKan account (named after the Minecraft name).
- **No passwords.** `PASSWORD_LOGIN_ENABLED=false` hides the form; no account has a stored password, so the server
  refuses password logins too. Registration and "forgot password" are disabled in the Admin Panel.
- **Signed in only on request** (since 2026-12-07; operator: signed in to an app only when opened from the Staff-Auth
  panel, so being signed in to Staff-Auth does not open sessions everywhere). `OIDC_REDIRECTION_ENABLED=false`: a
  signed-out visit shows the sign-in page with the "Sign in with Staff-Auth" button. The panel's WeKan card opens
  `/?trueog-sign-in`; `/trueog-signed-out.js` then starts the Staff-Auth sign-in unless the browser already has a WeKan
  session, while nginx's injected style keeps the sign-in page (`.auth-layout`) hidden for up to 3 seconds. The
  sign-in returns to the boards (`/`, not `/sign-in`) and the sign-in page stays hidden until WeKan leaves it (since
  2026-12-14: it flashed for a moment on the way back). From 2026-11-11 to 12-06 every signed-out visit went to
  Staff-Auth automatically.
- **Sign Out signs out everywhere** (since 2026-11-18). `OAUTH2_LOGOUT_ENDPOINT=/oauth2/sessions/logout`: WeKan's
  Sign Out (also deleting your own account) ends the WeKan session, then sends the browser to Staff-Auth's logout,
  like Gitea's Sign Out. Staff-Auth then signs the person out of itself and every app and shows "Logged out".
  Sign-outs by `trueog-wekan-authwatch` do not redirect (WeKan runs that hook only for its own sign-out actions).
  Before, WeKan's Sign Out ended only WeKan and opened the Staff-Auth panel. The injected style hides the member
  menu's "Log out everywhere" (since 2026-12-06): Sign Out already ends every session.
- **"Signed out of Staff-Auth" message.** nginx also loads `/trueog-signed-out.js` on every page. WeKan keeps its
  session in an HttpOnly cookie, so the script asks Meteor whether someone is signed in. When a sign-in ends (logout
  in Staff-Auth or another app, staff access changed), an open tab shows the message at once instead of an empty
  board; otherwise the next visit shows it once, on the sign-in page. Same text as Gitea's page, with "Sign in with
  Staff-Auth" and "Continue without signing in". WeKan's own Sign Out shows Staff-Auth's "Logged out" page instead.
- **No passkeys.** WeKan offers passkey sign-in whenever the browser supports WebAuthn. A passkey would let a person
  back in without Staff-Auth, so the server refuses passkey sign-in and adding passkeys (`server/passkeys.js`
  `PASSKEYS_DISABLED`; listing and removing stay), and the injected style hides the button and the Passkeys menu item.
- **Real client addresses.** `HTTP_FORWARDED_COUNT=1`: nginx resolves the visitor from Cloudflare's
  `CF-Connecting-IP` and sets `X-Forwarded-For` to exactly that address (one entry: Meteor's cookie endpoints and DDP
  use the header only when it has exactly `HTTP_FORWARDED_COUNT` entries; appending, as before 2026-12-07, made every
  visitor share one rate-limit bucket); WeKan listens on 127.0.0.1 only.
- **Patches** (`upgrade/wekan-patch-13.06.py`, same changes as this fork's source): `setBoardTeams` (members of a
  board's teams become board members server-side), `oidcSignup` (accounts created by the OIDC service need no
  invitation code although registration is disabled; `server/models/users.js`) and `noPasskey*` (passkeys refused;
  `server/passkeys.js`).
- **Ending a sign-in.** `trueog-wekan-authwatch` locks a WeKan account (disabled, sessions ended; open tabs closed
  within about 2 s through WeKan's own API) when its Staff-Auth account is deactivated or deleted, unlocks it when the
  account is active again, and signs a person out of WeKan (sessions ended, account not disabled) when Hydra no longer
  accepts the token from their last sign-in (logout, revocation, expiry). No account is exempt. Add each new WeKan
  version to `REVIEWED_WEKAN` after reading its source, or the service only watches.
- **Staff teams** (since 2026-12-14; operator: "TheMonsterEric and other staff like them should have the same general
  permissions as SKBotNL on wekan", then "Moderators should be able to edit the main kanban board but not Helpers").
  `TRUEOG_WEKAN_AUTHWATCH_TEAMS` gives each WeKan team its Staff-Auth roles; by default "TrueOG Developers" (ADMIN,
  DEVELOPER: the roles that may use Gitea; DiamondBank-OG is shared with it) and "TrueOG Moderators" (ADMIN, DEVELOPER,
  MODERATOR; the main board "Kanban" and DiamondBank-OG are shared with it, so Helpers edit neither). Every 10 s
  `trueog-wekan-authwatch` puts each linked, unlocked account with one of a team's roles in that team and gives it the
  board memberships the team gives, by WeKan's own rules (#4178, `grantedBy: ["team:<id>"]`; WeKan lets only board
  members edit; unarchived boards, templates excepted). To give a team another board, share the board with the team in
  WeKan, or run `authwatch/wekan-share-board-with-team.mjs "<team>" "<board title>"` as system (it also creates a
  missing team).
  If the service put the account in a team (`trueogTeamSync.teams`; before 2026-12-14 `trueogTeamSync.teamId`), it
  takes the team back on demotion, deactivation, deletion or lock, the way WeKan does when
  someone leaves a team (team-derived entries lose the grant; a board admin stays as a direct member; more than two
  at once are refused and alerted, like mass locks). Direct memberships, team membership given by hand and a removal
  made while the grant was still there are never undone. Unlike WeKan's own team change it writes the database
  directly, so a deactivated member keeps their card memberships and watches and no activity is logged. Its database role reads `uuid`, `deactivated` and `role` only; the
  role is read only for this, so it never holds up locking.

## Admin Panel settings (stored in WeKan's database, not in files)

| Setting | Value |
| --- | --- |
| Disable registration / forgot password | on / on |
| Display authentication method | off |
| OIDC button text (`oidcBtnText`) | `Sign in with Staff-Auth` (WeKan applies it only on some page updates; the style in `wekan.conf` shows it always) |
| Custom login logo image URL (`customLoginLogoImageUrl`) | `https://todo.true-og.net/trueog-logo.png` (since 2026-12-14; the earlier GitHub address answers 404) |
| Custom HTML after body start | `<style>/* TrueOG: hide the minicard completion checkbox */ .minicard-title .minicard-complete-toggle { display: none !important; }</style>` |

The WeKan account `staffauth-lockbot` (no password, marked `trueogLockBot`) is created by the authwatch installer;
it must stay an administrator and enabled for open tabs to close at once.
