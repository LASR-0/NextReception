# NextReception runbook

How to deploy NextReception on a server and keep it running. It assumes you're comfortable with Linux, Docker and Caddy, but not with this codebase.

The commands assume the checkout is at `/opt/nextreception` and that you run Docker as root with `sudo`. Run every `docker compose` command from the checkout folder.

**Contents**

1. [How it fits together](#how-it-fits-together)
2. [Before the first deploy](#before-the-first-deploy)
3. [First deploy](#first-deploy)
4. [Setting a site up](#setting-a-site-up)
5. [Pairing a kiosk iPad](#pairing-a-kiosk-ipad)
6. [Trying a whole visit with curl](#trying-a-whole-visit-with-curl)
7. [Updating to a new version](#updating-to-a-new-version)
8. [Watching the logs and alert lines](#watching-the-logs-and-alert-lines)
9. [Backups and restoring one](#backups-and-restoring-one)
10. [Rotating the HRT key](#rotating-the-hrt-key)
11. [Rotating the proxy secret](#rotating-the-proxy-secret)
12. [Applying a Node security release](#applying-a-node-security-release)
13. [If the build can't download](#if-the-build-cant-download)

## How it fits together

- **One container**, `api`, built on the server from this repository. It serves the API and the staff dashboard on one port, runs as an unprivileged user (65532) with a read-only root filesystem, and keeps its data on three Docker volumes:
  - `nextreception_data`: the SQLite database.
  - `nextreception_backups`: the daily backups.
  - `nextreception_files`: visitors' photos, one file each under a random name, readable only by the container's user. Not backed up (D75): a returning visitor whose photo is lost is asked for a new one.
- **Caddy, on the host**, terminates TLS, signs staff in through HRT (forward auth), and passes requests to the container's port. Two kinds of request skip the sign-in: the kiosk iPads' (`/api/kiosk/...`, checked by device token) and the links in NextReception's emails (`/links/...`, checked by the link's own token), which hosts open on their phones. It adds a secret header to every request; the API refuses any request without it, so the port is useless to anyone who skips Caddy.
- **The dashboard's live updates**: each open page keeps one request open to `/api/events` (server-sent events), through Caddy and its sign-in like any page. It carries only which visit changed; the page fetches the rest. A heartbeat every 25 seconds keeps it open, and the site block needs nothing extra for it. If it drops, the page says "Live updates have stopped" and checks the list every 30 seconds until it's back.
- **HRT**, on the same server, is the source of people, departments and locations. The API reads it once a day with an API key.

When the container starts, it applies any new database migrations, then serves. A backup is made once a day, and the HRT sync runs once a day.

## Before the first deploy

### What the server needs

- **Docker Engine with Docker Compose 2.24 or later** (`docker compose version`).
- **git**, to get and update the checkout.
- **Caddy 2.11.2 or later**, running on the host as a systemd service, with an `EnvironmentFile` in its drop-in (for example `/etc/caddy/caddy.env`). Earlier versions pass on identity headers a browser forges.
- **HRT**, running and reachable from the server.

### What to arrange with others

- **A hostname** for NextReception, and an internal DNS record pointing it at the server. Nothing faces the internet: use the internal DNS only.
- **An HRT API key**, created by an HRT admin account. The key acts as its owner, so its owner must be an admin for the sync to read everyone.
- **A higher daily limit for that key.** HRT's keys allow 10 requests a day by default. Each sync makes 4, so the default allows the daily sync and one "Sync now", and the next attempt that day fails. HRT answers a key over its limit with status 500 rather than 429, so the sync says "HRT answered /api/users with status 500" and names the limit as the first thing to check. Ask HRT's maintainer to raise the key's limit, to 100 a day for example. It's a change to the key's row in HRT's database, not to HRT's code.
- **NextReception's origin in HRT's `trustedOrigins`** (for example `https://reception.example.org`). HRT's maintainer adds it to HRT's configuration. Without it, sign-in works but people land on HRT afterwards instead of coming back to NextReception.
- **The admins' email addresses**, as HRT knows them, and the email domain staff addresses use.

## First deploy

### 1. Get the code

```sh
sudo git clone https://github.com/LASR-0/NextReception.git /opt/nextreception
cd /opt/nextreception
```

Check out the commit or tag you're deploying.

### 2. Decide how the container reaches HRT

From inside the container, `127.0.0.1` is the container itself, not the server. So `HRT_URL` is one of these:

- **`http://host.docker.internal:<port>`**, HRT's port on the host. This works only if HRT's port is published on more than `127.0.0.1`. Check with:

  ```sh
  sudo ss -ltnp | grep ':5844'
  ```

  `0.0.0.0:5844`, `*:5844` or `[::]:5844` means it will work; `127.0.0.1:5844` means it won't. A host firewall (ufw, for example) can also block traffic from Docker's networks to the host.
- **HRT's own `https://` address**, the way a browser reaches it. This works whatever HRT binds to, but only if the server resolves that name from inside Docker, and HRT's API isn't behind forward auth. If it is, the sync fails with "HRT redirected the sync, probably to its sign-in page".

You can test the choice once the container is running (step 6).

### 3. Write the env file

The settings and secrets live in an env file outside the repository, readable only by root:

```sh
sudo install -d -m 700 /etc/nextreception
sudo install -m 600 apps/api/.env.example /etc/nextreception/nextreception.env
sudo editor /etc/nextreception/nextreception.env
```

`apps/api/.env.example` explains every setting. Set at least:

| Setting | Value |
| --- | --- |
| `AUTH_EMAIL_HEADER`, `AUTH_NAME_HEADER` | The headers HRT's forward auth sets: `X-User-Email` and `X-User-Name` |
| `ADMIN_EMAILS` | The admins, comma-separated |
| `WARDEN_EMAILS`, `SUPER_USER_EMAILS` | Optional: fire wardens and super users, comma-separated |
| `PROXY_SECRET` | A new secret: `openssl rand -hex 32`. Caddy gets the same value (step 5) |
| `PUBLIC_ORIGIN` | `https://` and the hostname, with no path |
| `ORGANISATION_NAME` | Shown in the dashboard's header |
| `SIGN_OUT_URL` | Optional: a sign-out address for the dashboard's **Sign out** button to go to. HRT has none (its sign-out is a button), so leave it unset and use the next two |
| `SIGN_OUT_COOKIES`, `SIGN_OUT_COOKIE_DOMAIN` | Optional, together: HRT's session cookies, by name and comma-separated, and the domain they're set for, as the browser's cookie list shows them on HRT (DevTools, Application, Cookies). **Sign out** then clears them and opens NextReception's start, where HRT asks to sign in. It signs that browser out of HRT and every app behind its sign-in; HRT's own record of the session lasts until it expires. `PUBLIC_ORIGIN`'s host must be in the domain, or the API won't start. With none of the three set, there's no **Sign out** button |
| `HRT_URL` | From step 2 |
| `HRT_API_KEY` | The key from HRT |
| `EMAIL_DOMAIN` | The domain of staff email addresses |
| `SMTP_HOST`, `SMTP_PORT` | The internal mail relay, usually on 587 (STARTTLS) |
| `SMTP_USER`, `SMTP_PASS` | The relay's login, if it wants one: the shared service account (D103) |
| `MAIL_FROM`, `MAIL_FROM_NAME` | The sender: a reception mailbox the login may send as (D97) |

Optional: the organisation's logo in the header and its colours in the dashboard. Put the files in `/etc/nextreception/branding`, which the container reads at `/branding`:

```sh
sudo install -d -m 755 /etc/nextreception/branding
sudo install -m 644 logo.png /etc/nextreception/branding/logo.png
sudo install -m 644 theme.json /etc/nextreception/branding/theme.json
```

Then set `ORGANISATION_LOGO_FILE=/branding/logo.png` and `ORGANISATION_THEME_FILE=/branding/theme.json` (`.env.example` says what each file holds). Both are read at startup: after replacing one, restart the container. A file that isn't right stops the API, and its log names the problem.

Leave `MAIL_REDIRECT_TO` unset on the server: it's for development, where it sends every email to the developer instead.

Leave `DATABASE_FILE`, `BACKUP_DIR` and `PORT` as they are: `compose.yaml` sets them itself.

If you keep the env file somewhere else, or run Docker as a user other than root, see the variables below.

### 4. Build and start the container

```sh
sudo docker compose up --build -d
sudo docker compose ps
```

Within a minute, `ps` should show the container as `healthy`. The first build takes a few minutes.

`compose.yaml` reads these variables from the shell, or from a `.env` file beside it (git ignores it):

| Variable | Default | What it's for |
| --- | --- | --- |
| `NEXTRECEPTION_ENV_FILE` | `/etc/nextreception/nextreception.env` | The env file |
| `NEXTRECEPTION_PORT` | `3020` | The host port Caddy reaches the API on |
| `NEXTRECEPTION_ADDRESS` | `127.0.0.1` | The host address that port is published on |
| `NEXTRECEPTION_BRANDING_DIR` | `/etc/nextreception/branding` | The folder of the logo and theme files, read only at `/branding` |

The proxy secret, not the address, is what keeps others out. Even if the port is published more widely, the API refuses every request that didn't come through Caddy.

If the env file is missing, Compose stops and names the path. If a setting is missing or malformed, the container exits and its log names the setting:

```sh
sudo docker compose logs api
```

### 5. Add the site to Caddy

1. Add the proxy secret to Caddy's environment file (for example `/etc/caddy/caddy.env`), with the same value as `PROXY_SECRET`:

   ```sh
   NEXTRECEPTION_PROXY_SECRET=<the same value as PROXY_SECRET>
   ```

2. Copy the site block from `deploy/caddy/nextreception.caddy` into the Caddyfile, and change the three marked values: the hostname, HRT's forward-auth address, and the API's host port (`3020` unless you changed `NEXTRECEPTION_PORT`). Add the TLS settings your other sites use.
3. Check the Caddyfile, then **restart** Caddy. A reload doesn't read the environment file again, so the new secret would be missing:

   ```sh
   sudo caddy validate --config /etc/caddy/Caddyfile
   sudo systemctl restart caddy
   ```

   Restarting interrupts the other sites for a moment.

If Caddy is missing the secret, the API refuses every request with "This server only answers requests passed on by its proxy". That's on purpose: a mistake here fails closed.

### 6. Check it works

On the server:

```sh
# The container is healthy, migrated, backed up and synced.
sudo docker compose ps
sudo docker compose logs api | grep -E 'Database (migrated|up to date)|backed up|HRT sync'

# HRT is reachable from the container (prints an HTTP status, or why not).
sudo docker compose exec api /nodejs/bin/node -e \
  'fetch(process.env.HRT_URL).then((r) => console.log(r.status), (e) => console.log(e.cause?.code ?? e.message))'

# Skipping Caddy is refused, even with an identity header: expect 403.
curl -s -o /dev/null -w '%{http_code}\n' -H 'X-User-Email: someone@example.org' http://127.0.0.1:3020/api/me

# Kiosk routes skip the sign-in but not the secret: expect 400 (the code is
# malformed on purpose, so it isn't counted as a wrong guess). 302 means
# Caddy sent it to the sign-in; 403, that Caddy has no secret.
curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Content-Type: application/json' -d '{"code":"x"}' https://reception.example.org/api/kiosk/pair

# Email links skip the sign-in too: expect 404, the API's "This link doesn't
# work" page for a token no link has. 302 means Caddy sent it to the
# sign-in: the site block is from before 11 Dec 2026, so copy it again.
curl -s -o /dev/null -w '%{http_code}\n' https://reception.example.org/links/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA

# The relay takes NextReception's mail: sends three sample emails (an
# arrival, a delivery, "someone is looking after them") to your address,
# with times in the zone given. It prints "Sent: ..." for each, or the
# relay's answer for the first it refuses.
sudo docker compose exec api /nodejs/bin/node dist/sample-email-cli.js --to you@example.org --zone Australia/Brisbane
```

Open the samples in Outlook, on the desktop and on a phone: the buttons work and look like buttons, the phone number and web addresses in the delivery's message aren't links, and each button opens NextReception's "This link doesn't work" page (their links are well formed but belong to no visit) without asking you to sign in. On a development machine, the same command is `pnpm --filter @nextreception/api sample-email --to ...`, and the samples go to `MAIL_REDIRECT_TO`.

In a browser, at NextReception's address:

1. You're sent to sign in, and come back to NextReception afterwards (if you land on HRT, its `trustedOrigins` is missing NextReception's origin).
2. The header shows the organisation's name.
3. The People page says when HRT was last synced. As an admin, press **Sync now**: it should finish with the counts of what changed.
4. Signed in as someone who isn't an admin, there's no **Sync now**.
5. In the browser's developer tools, the console shows no content security policy errors.
6. The live updates come through Caddy: in the console, run `new EventSource("/api/events").addEventListener("heartbeat", () => console.log(new Date()))`. It prints the time every 25 seconds, for as long as the page stays open. Nothing printed after a minute means something between the browser and the API is holding the stream back; times in bunches, that it's buffering it.
7. A page's address works on its own: open Kiosk setup, choose its Buttons tab and reload. The same tab, for the same site, opens again; so does the address pasted into a new tab.
8. With `ORGANISATION_LOGO_FILE` and `ORGANISATION_THEME_FILE` set, the header shows the logo and the primary buttons and links take the organisation's colours, in light and dark (switch the computer's appearance and the page follows, until the header's sun or moon picks one).
9. With `SIGN_OUT_COOKIES` set, **Sign out** in the header takes you to HRT's sign-in, and HRT itself asks you to sign in again too.

To check the Caddy block itself against a real Caddy, with forged headers, run `deploy/caddy/test/check.sh` on a development machine (see the comment at its top). It holds the live updates stream open for 28 seconds; `STREAM_CHECK_SECONDS=610` holds it for ten minutes.

## Setting a site up

In the dashboard, as an admin: **Sites**, then **Add a site**, picks an HRT location that has no site yet. The new site starts with the location's name and time zone, the usual settings and no buttons, and opens in **Kiosk setup**, where its home screen, buttons, departments and settings are set up; **Publish to kiosk** sends them to its iPads. Deleting a site isn't in the dashboard. An admin can, signed in at NextReception's address, from the browser's developer tools console, with the site's id (`site_setup sites` lists them):

```js
(await fetch("/api/sites/4", { method: "DELETE" })).status
```

`204` is deleted. A site with buttons, iPads or visits on record is refused, with the reason in the answer's body; delete its buttons and devices first. A site with visits can't be deleted until they've all reached the end of their retention.

The `site-setup` command does the same from a setup file, to copy a setup between sites or keep one outside the dashboard: one site's settings, buttons (with their questions, couriers and recipients) and the departments it hides, as JSON. People are named by email and departments by name. A department shows on a site's kiosk only if HRT lists an active manager for it based at that site (D84, D86): those managers are who it notifies, and a manager at another site is never told, so fix a missing one in HRT. A button's recipient is one of three kinds (D85): a person, `{"kind": "PERSON", "email": ..., "role": ...}` (a recipient with no `kind` is a person); a department's HRT managers based at the site, all of them, `{"kind": "DEPARTMENT_MANAGERS", "department": ..., "role": ...}`; or everyone active at the site with an HRT job title, `{"kind": "JOB_TITLE", "jobTitle": ..., "role": ...}`, case ignored. Keep the real sites' files outside the repo.

On the server, from the folder with `compose.yaml` (`-T`, so files can go in and out):

```sh
site_setup() { sudo docker compose exec -T api /nodejs/bin/node dist/site-setup-cli.js "$@"; }

# The sites, and the locations without one, with their ids.
site_setup sites

# A site for a location, with the defaults. --as names the admin (one of
# ADMIN_EMAILS); it's recorded in the audit log.
site_setup add 4 --as you@example.org

# The site's whole setup, to edit or keep.
site_setup export 1 > north.json

# Replace the site's setup with a file's. First a dry run, which says what
# would change and saves nothing; then again with --apply.
site_setup import 1 --as you@example.org < north.json
site_setup import 1 --as you@example.org --apply < north.json

# The kiosk shows the setup as last published (D59): publish it.
site_setup publish 1 --as you@example.org
```

An import is all or nothing: any problem (an email no one has, a department that doesn't exist, a button that breaks a rule) refuses the whole file, naming each problem by where it is in the file and the rule's name. In the file, a button, question or courier with an `id` is the one already there and is kept; one without is new; one left out is deleted. So to copy one site's setup to another, remove the ids first. An export imported back changes nothing.

On a development machine, the same commands run as `pnpm --filter @nextreception/api --silent site-setup ...` (`--silent` keeps pnpm's own lines out of an exported file).

To check what the kiosk will show, as an admin in the browser: `/api/sites/1/kiosk-config` is the setup as it is now, and `/api/sites/1/kiosk-config?source=published` is what's published. `/api/sites/1` says whether the site has unpublished changes. `/api/sites/1/departments` lists the departments, each with `hasHrtManager`, `hasManagerAtSite` and `onKiosk`: one with `hasManagerAtSite` false is off that site's kiosk until someone gives it a manager there in HRT (with `hasHrtManager` true, its managers are all at other sites). Kiosk setup in the dashboard shows the same: its preview, its Departments tab, and **Discard changes**.

## Pairing a kiosk iPad

Each reception iPad is a device of one site: it shows that site's published setup, and visitors who sign in on it are that site's. Pairing gives the iPad a token, which it keeps in its Keychain and sends with every request; the server keeps only a hash of it.

1. **Add the device.** In the dashboard, as an admin: **Devices**, with the site picked, then **Add device** and a name for the iPad. It shows a six-digit code, which works once, for 10 minutes, and isn't shown again.
2. **Type the code on the iPad**, in the app's pairing screen.
3. **Check the device**, on the Devices page: it shows as paired, and online once it checks in, within about a minute.

Afterwards, from the device's card on the Devices page:

- **The code expired, or a new iPad replaces this one:** **Pair again** gives a new code. If the device was paired, its old iPad is stopped at once.
- **An iPad is lost, or retired:** **Unpair** stops it on its next request. The device stays, to be paired again.
- **Rename** it.
- **Delete** it, only for a device no visitor signed in on (otherwise, unpair it).

The same can be done through the API, as the Devices page does: `POST /api/devices` with `{"siteId": ..., "name": ...}`, then `POST /api/devices/<id>/pair-again`, `/unpair`, `PATCH` and `DELETE /api/devices/<id>`.

Ten wrong codes within 10 minutes, from any iPad, stop all pairing until they're 10 minutes old, and log a `pairing_locked` alert line (below). Wait, then try again.

The iPads need two things from Caddy: the site block's `@staff` matcher, which lets `/api/kiosk/...` skip the sign-in (a block copied before 8 Dec 2026 doesn't have it: copy it again), and a certificate they trust (installed by your device management, for example). The last check in [6. Check it works](#6-check-it-works) tests the first.

## Trying a whole visit with curl

Until the iPad app exists, this walks one visit through the kiosk API as an iPad would, with curl, and through the dashboard in the browser: pair, check in, read the configuration, search for the host, sign a visitor in with a photo, watch them arrive on the Visits page, claim them from the host's email, see who's on site, sign them out. Use it after a deploy, to check the kiosk's side and the live updates end to end. The test suite runs the same visit (`apps/api/src/whole-visit.test.ts`), and the live updates' part of it, through open streams (`apps/api/src/live-visit.test.ts`).

The visit is real: it's in the site's visits for the day and kept like any other, and the device stays in the list. So do it before the site's kiosk is in use, with an invented visitor. You need:

- a site whose published setup has a check-in button asking the visitor's full name, who they're here to see (people) and a photo. If the button asks anything else that's required, add an answer for it in step 5, as the configuration describes it
- a JPEG of up to 4 MB, as `photo.jpg` (any picture)
- `curl`, `base64` and `python3` on a machine that reaches NextReception's address. The curl lines go through Caddy, which lets `/api/kiosk/...` skip the sign-in.

1. **Add a device.** In the browser, signed in as an admin, in the developer tools' console (with the site's id):

   ```js
   await (await fetch("/api/devices", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ siteId: 1, name: "Curl test" }) })).json()
   ```

   Keep the answer's `pairingCode`, and the device's `id`.

2. **Pair, as the iPad does.** In a shell, with the pairing code:

   ```sh
   NR=https://reception.example.org
   CODE=123456
   TOKEN=$(curl -sS -X POST -H 'Content-Type: application/json' -d "{\"code\":\"$CODE\"}" "$NR/api/kiosk/pair" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
   echo "${#TOKEN}"
   kiosk() { curl -sS -H "Authorization: Bearer $TOKEN" -H 'Kiosk-Config-Version: 1' "$@"; echo; }
   ```

   `43` is a token. `0` means the pairing was refused: run the `curl` without the `TOKEN=$(...)` around it to see why (a refused code isn't used up, but counts towards the pause after ten wrong ones).

3. **Check in, and read the configuration:**

   ```sh
   kiosk -X POST -H 'Content-Type: application/json' -d '{"appVersion":"curl","batteryLevel":null,"isCharging":null}' "$NR/api/kiosk/check-in"

   # Each button's id, type and label, and its questions' ids and types.
   kiosk "$NR/api/kiosk/config" | python3 -c '
   import json, sys
   for button in json.load(sys.stdin)["buttons"]:
       fields = [(field["id"], field["type"]) for field in button.get("fields", [])]
       print(button["id"], button["type"], button["label"], fields)'
   ```

   The check-in answers with when the setup was published; the device list now shows the device online. Without the whole pipe, the second command shows the configuration as the iPad reads it.

4. **Search for the host**, as the visitor types (2 characters or more), with the button's id from step 3:

   ```sh
   BUTTON=1
   kiosk -X POST -H 'Content-Type: application/json' -d "{\"buttonId\":$BUTTON,\"query\":\"sam\"}" "$NR/api/kiosk/hosts/search"
   ```

   The answer lists the site's own people first, then other sites' with `basedAt`, then departments, as the button's host scope allows; job titles show unless an admin has switched them off (`showJobTitles` in `/api/settings`). Keep the host's `personId`.

5. **Sign a visitor in, with the photo.** With the button's id and its questions' ids from step 3, and the host's `personId` from step 4:

   ```sh
   FIELD_NAME=1 FIELD_HOST=2 FIELD_PHOTO=3 PERSON=42
   {
     printf '{"signInKey":"%s","buttonId":%s,"answers":[' "$(cat /proc/sys/kernel/random/uuid)" "$BUTTON"
     printf '{"type":"FULL_NAME","fieldId":%s,"value":"Test Visitor"},' "$FIELD_NAME"
     printf '{"type":"HOST","fieldId":%s,"host":{"kind":"PERSON","personId":%s}},' "$FIELD_HOST" "$PERSON"
     printf '{"type":"PHOTO","fieldId":%s,"photo":{"kind":"TAKEN","jpeg":"' "$FIELD_PHOTO"
     base64 -w0 photo.jpg
     printf '"}}]}'
   } > sign-in.json
   kiosk -X POST -H 'Content-Type: application/json' --data-binary @sign-in.json "$NR/api/kiosk/sign-in"
   ```

   Before you run it, open the **Visits** page for the site in a browser tab, signed in as an admin or the host, and leave it open. Within a few seconds of the answer, without reloading, the visitor appears on it, "Waiting for a host". If they take up to 30 seconds, and the page says "Live updates have stopped", the stream isn't getting through: see check 6 in [Check it works](#6-check-it-works).

   The answer is the `visitId` and the host's name, as the Thanks screen shows it. A refusal names the question (`path`) and the rule broken, and saves nothing. Sending the same file again gives the same answer and no second visit, as its `signInKey` is the same; running the block again writes a new key, for a second visitor.

6. **Read the host's email, and claim the visitor.** Within a few seconds the host gets "Test Visitor has arrived at" the site's name, with four buttons; outside production it goes to `MAIL_REDIRECT_TO` instead, its subject starting `[For <the host's address>]`. On a phone, open **Claim this visitor** and press its button: the page says you've claimed them, the Visits page shows "Claimed by" the host within a few seconds, and `/api/visits/<visitId>` (step 7) shows `claimedByName`. **Set when they'll leave** sets a time today: at that time the API signs the visitor out itself (`VISIT_WINDOW`), as it does anyone still signed in at the site's end-of-day sign-out (`END_OF_DAY`). No email means a problem to find in the log ([alert lines](#watching-the-logs-and-alert-lines)): `notification_failed` if the relay refused it, `visit_reached_nobody` if nobody could be told.

7. **See who's on site**, as the kiosk's sign-out screen lists them:

   ```sh
   kiosk "$NR/api/kiosk/signed-in"
   ```

   And as the dashboard does, in the browser, signed in as an admin or the host: `/api/visits?siteId=1` is the site's visits today, `/api/visits/<visitId>` one of them, and `/api/visits/<visitId>/photo` its photo: the same picture, at most 800 px on its longer side.

8. **Sign out at the kiosk**, with the `visitId`:

   ```sh
   VISIT=17
   kiosk -X POST -H 'Content-Type: application/json' -d "{\"visitId\":$VISIT}" "$NR/api/kiosk/sign-out"
   ```

   The answer says goodbye by short name, with `"alreadySignedOut":false`; again, it says `true` and changes nothing. The Visits page shows them signed out within a few seconds, and `/api/visits/<visitId>` shows `SIGNED_OUT`, by `KIOSK`, and the device's name.

   To try the dashboard's own buttons too, sign a second visitor in (step 5), and on the Visits page, signed in as the host, open them: **Claim this visitor**, a time under **Leaving at**, then **Sign out**. Each shows on any other open Visits page within a few seconds. An admin who isn't in HRT isn't offered **Claim this visitor** (only people in HRT can claim), but can set **Leaving at** and sign out.

9. **Check the log, and tidy up.** On the server, from the checkout folder:

   ```sh
   sudo docker compose logs api | grep -c 'Test Visitor'
   ```

   `0`: nothing a visitor types is logged. Delete `sign-in.json`, and unpair the device in the console, `await fetch("/api/devices/<id>/unpair", { method: "POST" })`: it can't be deleted once a visitor has signed in on it.

On a development machine, set `NR=http://localhost:5173`: the dashboard's dev server adds the proxy secret, as Caddy does, and the console steps work in its page. `/proc/sys/kernel/random/uuid` and `base64 -w0` are Linux's: on a Mac, use `uuidgen` and `base64 -i photo.jpg`.

## Updating to a new version

```sh
cd /opt/nextreception
sudo git pull
sudo docker compose up --build -d
sudo docker compose logs --since 10m api
```

The container applies any new migrations before it serves; the log says "Database migrated" with their names, or "Database up to date". If a migration fails, the container logs an alert line (below), exits and restarts, and the database is left as it was or with the migration marked as failed.

The data and backups volumes are kept. Never run `docker compose down -v`: `-v` deletes them.

## Watching the logs and alert lines

The API logs one JSON object per line. Docker keeps up to 5 files of 10 MB each:

```sh
sudo docker compose logs -f api
```

One warning is worth knowing too: `HRT locations skipped: their states aren't in the map`. A location whose state isn't in `STATE_TIME_ZONES` is left out of the sync, with its people (states outside Australia, for example). If the states it names should be there, the map has a mistake. The People page's last-run summary says the same.

Problems that need someone's attention are logged at level `error` or `warn` with an `alert` field. Four of them are also emailed to the alert recipients (`ALERT_EMAILS`, else `ADMIN_EMAILS`): `hrt_sync_failed`, `backup_failed`, `notification_failed` and `visit_reached_nobody` (D92). Each of those is emailed at most once in 24 hours, and no more than 3 of them in 24 hours in all, first come first sent; past that they're only in the log, as `Admin alert not emailed` with `why`. The email that emails are failing keeps trying every 8 minutes for a day, so it arrives once the relay answers again. `device_offline` is emailed outside those limits. The rest are only in the log, so check for them every day:

```sh
sudo docker compose logs --since 24h api | grep '"alert":'
```

| Alert | Meaning | What to do |
| --- | --- | --- |
| `hrt_sync_failed` | The HRT sync failed, so nothing changed. `reason` and `message` say why: `refused_key` (check `HRT_API_KEY`), `not_admin` (the key's owner isn't an HRT admin), `rate_limited` (the key's daily limit is used up, see [Before the first deploy](#what-to-arrange-with-others)), `unreachable`, `timed_out` or `redirected` (check `HRT_URL`, step 2), `http_error` or `unexpected_answer` (HRT answered something the sync doesn't understand; a 500 is most often the key's daily limit, which HRT reports as 500 rather than 429) | Fix the cause, then press **Sync now**. Otherwise the sync tries again 6 hours later |
| `backup_failed` | The daily backup failed | Check the volume has space; the backup is tried again every hour |
| `migration_failed` | A migration failed at startup, so the container exits and restarts | Read `reason`. Restore a backup, or roll back to the previous version, and ask a developer |
| `repeated_errors` | 5 or more server errors (500s) within 10 minutes. Logged at most once an hour | Look at the `Request failed` lines just before it for the cause |
| `notification_failed` | An email couldn't be sent after 5 tries over about 15 minutes (`notificationId`, `kind`, and the relay's `errorCode` or `responseCode`) | Check the relay settings (`SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`) and that the relay answers; the email itself isn't sent again |
| `visit_reached_nobody` | A visitor signed in and nobody could be told: everyone routing reached was away, inactive in HRT or without an address, and so was the button's fallback group (`visitId`) | Tell reception. Then fix the routing: as an admin, `/api/routing-warnings` lists what reaches nobody now |
| `device_offline` | A paired kiosk iPad hasn't checked in for `DEVICE_OFFLINE_ALERT_MINUTES` (15 unless changed), so the alert recipients are emailed (`deviceId`). Once per outage; its next check-in ends it | Check the iPad is on, charging, on the Wi-Fi and showing the sign-in app |
| `bad_links` | 20 or more unknown or expired email links opened within 10 minutes. Logged at most once an hour | One person with an old email does this rarely. Look at the `/links/[token]` request lines around it: many from one `client` address means something is guessing |
| `pairing_locked` | 10 wrong pairing codes within 10 minutes, from any iPad, so all pairing stops until they're 10 minutes old (D71). Logged at most once every 10 minutes | If no admin was pairing an iPad then, something on the network is guessing codes: look at the `POST /api/kiosk/pair` request lines around it. Otherwise wait 10 minutes and pair again |

## Backups and restoring one

Backups hold the database only, not visitors' photos (the files volume), on purpose: photos are kept for months, not years, and a lost one is simply taken again.

Once a day, at the first hourly check after 01:00 (`BACKUP_HOUR` in `BACKUP_TIME_ZONE`, default Australia/Brisbane), the API copies the database into the backups volume, as `nextreception-<UTC time>.db`, and keeps the newest 14. A backup missed while the container was down is made at the next check, including at startup. Each copy is checked before it's kept.

The backups volume is on the server's disk at:

```sh
sudo docker volume inspect nextreception_backups --format '{{ .Mountpoint }}'
```

Point the server's own backup job at that folder, to take copies off the server. Each backup appears under its final name only once it's complete, so the job never takes a half-written file.

### Restoring a backup

1. Stop the API:

   ```sh
   cd /opt/nextreception
   sudo docker compose stop api
   ```

2. If the backup isn't in the backups volume (for example, a copy from the server's backup job), copy it in:

   ```sh
   sudo docker compose cp ./nextreception-20261201T150003Z.db api:/backups/
   ```

3. Restore it, naming the file. This keeps the current database as `before-restore-<time>.db` files in the backups volume, copies the backup over the database, and deletes the old database's `-wal` and `-shm` files. Those must go: SQLite would otherwise apply the old database's unsaved changes to the restored one.

   ```sh
   sudo docker compose run --rm --no-deps -e BACKUP=nextreception-20261201T150003Z.db \
     --entrypoint /nodejs/bin/node api -e '
       const fs = require("fs");
       const from = "/backups/" + process.env.BACKUP;
       if (!process.env.BACKUP || !fs.existsSync(from)) throw new Error("No such backup: " + from);
       const db = "/data/nextreception.db";
       const stamp = new Date().toISOString().replace(/[-:.]/g, "");
       for (const end of ["", "-wal", "-shm"]) {
         if (fs.existsSync(db + end)) fs.copyFileSync(db + end, "/backups/before-restore-" + stamp + ".db" + end);
       }
       fs.copyFileSync(from, db);
       for (const end of ["-wal", "-shm"]) fs.rmSync(db + end, { force: true });
       console.log("Restored " + process.env.BACKUP);'
   ```

4. Start the API, and check it's healthy:

   ```sh
   sudo docker compose up -d
   sudo docker compose ps
   sudo docker compose logs --since 5m api
   ```

   The log says "Database up to date", or "Database migrated" if the backup is older than the latest migrations. Changes made since the backup was taken are gone; the next HRT sync brings people and departments up to date again.

The `before-restore-` files aren't removed automatically: delete them once you're sure.

## Rotating the HRT key

1. In HRT, signed in as the admin who'll own it, create a new API key. Ask HRT's maintainer to raise its daily limit, as for the first key.
2. Put it in the env file as `HRT_API_KEY`.
3. Recreate the container, so it starts with the new key (`restart` would keep the old one):

   ```sh
   sudo docker compose up -d
   ```

4. On the People page, press **Sync now**, and check it finishes.
5. Delete the old key in HRT.

## Rotating the proxy secret

The proxy secret is in two places, which must match: `PROXY_SECRET` in the env file, and `NEXTRECEPTION_PROXY_SECRET` in Caddy's environment file.

1. Make a new one: `openssl rand -hex 32`.
2. Put it in both files.
3. Restart Caddy and recreate the container, one straight after the other. Between the two, requests are refused:

   ```sh
   sudo systemctl restart caddy
   sudo docker compose up -d
   ```

## Applying a Node security release

Apply a critical Node security release within 48 hours, and others within a week. Dependabot proposes new base images only after a 7-day cooldown, so for a security release, update them by hand:

1. Note the new Node 26 version, for example `26.14.1`, and find the new images' digests:

   ```sh
   docker buildx imagetools inspect node:26.14.1-trixie-slim --format '{{ json .Manifest.Digest }}'
   docker buildx imagetools inspect gcr.io/distroless/nodejs26-debian13:latest --format '{{ json .Manifest.Digest }}'
   ```

2. Check the distroless image already has the new Node (it can take a day or two after Node's release). It should print the new version:

   ```sh
   docker run --rm gcr.io/distroless/nodejs26-debian13@<digest> --version
   ```

3. In a branch, update both `FROM` lines in the `Dockerfile` (tag and digest), and the Node version everywhere else it's written (`git grep -n 26.14.0`: `.nvmrc`, the README, `CLAUDE.md` and a comment in `pnpm-workspace.yaml`). To run the checks on it locally: `nvm install <version>`, then `npm install -g pnpm@11.29.0` again, since nvm keeps global packages per Node version.
4. Open a pull request. CI builds and scans the new image. Merge when it passes.
5. On the server, [update](#updating-to-a-new-version), then check the running version:

   ```sh
   sudo docker compose exec api /nodejs/bin/node --version
   ```

## If the build can't download

**Behind a firewall that inspects TLS** (one that re-signs HTTPS with its own root CA), npm and pnpm fail with "self-signed certificate in certificate chain". Give the build that CA, as `compose.override.example.yaml` describes:

```sh
cp compose.override.example.yaml compose.override.yaml
cp /etc/ssl/certs/ca-certificates.crt ./docker-ca-bundle.crt
sudo docker compose up --build -d
```

The CA is only used while building; it isn't kept in the image. Git ignores both copies.

**If the base images won't download** (for example, a network that cuts large downloads), pull them on another machine, by the exact digests in the `Dockerfile`, and carry them over:

```sh
# On a machine that can download them:
docker pull node:26.14.0-trixie-slim@sha256:<digest from the Dockerfile>
docker pull gcr.io/distroless/nodejs26-debian13:latest@sha256:<digest from the Dockerfile>
docker save node@sha256:<digest> gcr.io/distroless/nodejs26-debian13@sha256:<digest> -o base-images.tar

# On the server:
sudo docker load -i base-images.tar
sudo docker compose up --build -d
```

The build uses images already on the server when their digests match, even untagged. This was tested with Docker's containerd image store; `docker info` shows `driver-type io.containerd.snapshotter.v1` when that's the one in use.
