# Rebuilding the loop on a new Mac

If the Mini dies (its disk, its board, a theft), this page brings the whole
loop back on another Mac: the tracker with every project's tickets, the
lanes, the relay, the nightly backup, the public address and the alarms. Go
from the top, one step at a time, and stop at the first step whose result
does not look like the good result written under it.

It points at the pages that already say how to do a part (getting the
database back, restoring it) rather than copying them, so they cannot drift
apart. Nothing here has been rehearsed on a second Mac yet.

If the Mini restarted itself and you want to know why, see
[MINI_CRASHES.md](MINI_CRASHES.md).

## Who does what

Each step says who runs it:

- **Dane**: a browser login, a billing screen, a real secret value, or a
  decision only he can make (`CLAUDE.md`, "How to work with Dane"). Every
  account below is his, so every sign-in is his.
- **A session**: a hand-run Claude session in a Terminal on the new Mac,
  started from the Spirality checkout once it exists (step 4). It runs every
  other command and checks each result. Never a loop lane: the lanes are what
  is being rebuilt.

## Part 1: the accounts it needs

Every account is Dane's, in his name. This page names them and the keys they
feed, never a value, password or recovery code. Where a key lives in Doppler,
`npm run doctor` (step 9) lists it as present or MISSING without showing it.

| Account | What it is for | What breaks without it |
|---|---|---|
| **GitHub**, user `mentor24-maker` | Every project's code (`mentor24-maker/spirality`, `starcaster`, `wavecenter` and the others), the pull requests the lanes open, and the private `mentor24-maker/spirality-machine-backup`, which holds the nightly tracker database and the Mini's launch agents ([OFF_MINI_BACKUP.md](OFF_MINI_BACKUP.md)). | Nothing can be cloned, no pull request opened or merged, and no backup fetched. Without it there is no database to restore. |
| **Doppler**, project `spirality` | Every key the loop and tracker read, by name: the tracker sign-ins (`TRACKER_TOKEN_*`), `RESEND_API_KEY` and `TRACKER_NOTIFY_TO`, `CLAUDE_CODE_OAUTH_TOKEN_<ACCOUNT>` (one per Claude account) with the switch `CLAUDE_ACCOUNT`, `CHECKIN_URL`. The lanes' own config is `dev`; the operator's own tracker sign-in sits apart in `dev_operator` (`spirality.project.json`). | Nothing runs: every lane, the door (`npm run clickup`) and the tracker's email read their keys through Doppler. |
| **Claude subscription** | The model every lane pass, the tracker's title suggestions and its next-task suggestions run on. The lanes sign in with a long-lived token (`CLAUDE_CODE_OAUTH_TOKEN_<ACCOUNT>`, one per account, picked by `CLAUDE_ACCOUNT`; good for about a year, made by `claude setup-token`). | Every lane pass fails at its start. |
| **Tailscale** | The public address `trackerPublicUrl` (`https://mac-mini.tail7fc5c6.ts.net:8443`), through Tailscale Funnel: how StarCaster's server on Vercel, and anyone using `https://spirality.alphire.agency`, reach the tracker. | The tracker still works on the home network (`http://mac-mini.local:4180`), but nothing outside it can reach it: no page from the internet, no bug reports or alarms from StarCaster's live site. |
| **Resend** (email) | The hand-over email when a ticket enters one of Dane's two statuses, and the invite and password-reset emails. Its keys are `RESEND_API_KEY` and `TRACKER_NOTIFY_TO` in Doppler. | No hand-over, invite or reset email; the tracker says once in its log that email is off. |
| **Apple ID in Messages** (texts) | The hand-over text. It has no key: the tracker sends it through the Messages app on the Mac it runs on, as whatever Apple ID Messages is signed in to ([TRACKER_MVP.md](TRACKER_MVP.md), section "Running it", its paragraph "The hand-over text"). | No hand-over texts; each is logged `hand-over text NOT sent` and tried again later. |
| **The outside check-in service** | The one alarm that does not run on the Mini: it expects a ping every relay wake and texts or emails Dane when they stop ([WATCHDOGS.md](WATCHDOGS.md), "The outside check-in (SP-450)"). Its address is `CHECKIN_URL` in Doppler. | While the Mini is dead it is the thing that tells him. After the rebuild, pings resume on their own once the relay runs; nothing to set up unless the address changed. |
| **Vercel** | The forwarding site `spirality-tracker-page`, which answers `https://spirality.alphire.agency` and hands everything to the public address. It does not run on the Mini, so it survives the Mini's death. | Only matters if the public address changes (step 11). |

## Part 2: the steps, in order

Paths below are the Mini's layout: home folder `/Users/daneofearth`,
checkouts in `~/WebApps/<name>`, logs in `~/loop-logs`, the tracker's data
in `~/spirality-tracker`. Keeping that layout lets the backed-up launch
agents work as they are (step 7). Keep the same user name if you can.

### 1. Name the Mac (Dane)

In System Settings → General → Sharing, set the Local hostname to
`mac-mini`, so `http://mac-mini.local:4180` (the `trackerUrl` every link,
text and email uses) points at the new Mac. Turn off sleep in System
Settings → Energy, so the lanes keep running with the lid closed or the
screen off.

**Good result:** `scutil --get LocalHostName` prints `mac-mini`.

### 2. Install the tools (a session, or Dane)

Homebrew first (its own page, brew.sh, gives the one-line installer), then:

```bash
brew install node git gh dopplerhq/cli/doppler tailscale
curl -fsSL https://claude.ai/install.sh | bash
```

The lanes look for their tools only in `/opt/homebrew/bin`, `/usr/local/bin`,
`/usr/bin`, `/bin` and `~/.local/bin`; the installer refuses if `npm`,
`node`, `doppler`, `claude`, `git` or `gh` is not in one of them
(`scripts/install_loop_runner.sh`).

**Good result:** each of these prints a version:
`node --version; gh --version; doppler --version; claude --version; git --version`.

### 3. Sign in (Dane: browser logins)

Each opens a browser; each is Dane's.

```bash
gh auth login        # GitHub.com, HTTPS, log in with a web browser, as mentor24-maker
doppler login        # the Doppler workplace that holds project spirality
claude               # sign in to the Claude subscription, then /exit
```

Then sign Messages in to his Apple ID (open the Messages app; Messages →
Settings → iMessage).

**Good result:** `gh auth status` names `mentor24-maker`;
`doppler me` names his workplace; Messages shows his Apple ID.

### 4. Clone the checkouts (a session)

```bash
mkdir -p ~/WebApps && cd ~/WebApps
gh repo clone mentor24-maker/spirality
cd spirality && npm ci
```

Then clone each project whose lanes ran on the Mini, beside it in
`~/WebApps` (`gh repo clone mentor24-maker/<name>`). The list of which ones
is the backed-up launch agents (step 6): each `<prefix>.loop-build.plist`
names its project's folder. Setting up a project's own app (its database,
its website) is that project's business, not this page's.

**Good result:** `git -C ~/WebApps/spirality status` says
`On branch main` and `nothing to commit`.

From here on, a session runs from `~/WebApps/spirality`.

### 5. Bring the tracker's database back (a session)

The newest database is a release in the off-Mini backup. Follow
[OFF_MINI_BACKUP.md](OFF_MINI_BACKUP.md), "Getting a database back", in a
scratch folder (it downloads `tracker-YYYY-MM-DD.db.gz` and unzips it). Pick
the newest `tracker-YYYY-MM-DD` that `gh release list` shows.

Then put it where the tracker looks, `trackerDataDir` (`~/spirality-tracker`):

```bash
mkdir -p ~/spirality-tracker/backups
cp tracker-YYYY-MM-DD.db ~/spirality-tracker/tracker.db
```

On a new Mac the tracker is not running yet, so the stop and set-aside steps
of [TRACKER_MVP.md](TRACKER_MVP.md), "Restoring a backup" (under "Running
it") have nothing to do: the copy above is its step 3, and its step 4 comes
with step 7 here. If the Mini's own disk can still be read, its
`~/spirality-tracker/backups/` folder may hold a newer night; take the newest
of the two.

**Good result:** `ls -l ~/spirality-tracker/tracker.db` shows a file of tens
of megabytes. Anything written after that night's backup is not in it.

### 6. Fetch the launch agents (a session)

```bash
cd ~ && gh repo clone mentor24-maker/spirality-machine-backup
ls spirality-machine-backup/launch-agents/
```

**Good result:** a list of `.plist` files, `com.spirality.*` among them.

### 7. Scope the lanes' Doppler, then put the jobs back

**First (Dane, because sessions are refused Doppler writes):**

```bash
bash scripts/move_operator_token.sh
```

On a new Mac its job is to write the lanes' own Doppler token file
(`dopplerLaneTokenFile`, `~/.config/spirality/spirality-lanes.doppler-token`),
which is not in any backup; the steps already done before the Mini died say
so and are skipped. Without the file every lane pass logs
`LANE DOPPLER NOT SCOPED` and runs on the Mac's own Doppler login, which can
read his sign-in.

**Good result:** its last line is
`TRACKER_TOKEN_OPERATOR: only in dev_operator`.

**Then the jobs (a session).** Spirality's own jobs (the three lanes, the
relay, the tracker and its nightly backup) are best written afresh, since the
installer reads this Mac's paths itself:

```bash
./scripts/install_loop_runner.sh --install
```

It also marks the checkout trusted in Claude's settings and starts the
tracker on the database from step 5. macOS may ask whether `node` may accept
incoming connections: Dane answers Allow.

For each other project, two cases:

- **Its lanes run on Spirality** (its backed-up plists run Spirality's
  `scripts/loop_runner.sh`): `./scripts/install_loop_runner.sh --install --project ~/WebApps/<name>`.
- **It still runs its own copy of the loop** (StarCaster, until its own queue
  removes it, `CLAUDE.md`): put its backed-up plists back as
  [OFF_MINI_BACKUP.md](OFF_MINI_BACKUP.md), "Getting a launch agent back",
  says, one `cp` and one `launchctl bootstrap` per plist. They work as they
  are when the paths match; when they do not, that project's own installer
  writes them afresh.

WaveCenter is neither case: it stays separate and runs its own door (WC-278,
[INTEGRATION.md](INTEGRATION.md)), so put its own plists back the same way.

Its other jobs (StarCaster's workers, WaveCenter's ratings) come back the same
way, from their plists.

**Then the tracker as a system service (Dane, administrator password).**
The installer above puts the tracker and its nightly backup in the desktop
session, where a desktop crash or a log-out stops them. One command moves
both to system services that start at boot with nobody logged in
([TRACKER_MVP.md](TRACKER_MVP.md), "As system services"). It needs `sudo`,
so a session prints it and Dane runs it, after the token script at the
top of this step (that file is how the tracker reads its email and
suggestion keys with nobody logged in; without it the install still works,
and says `KEYS NOT READY:`):

```bash
sudo ~/WebApps/spirality/scripts/install_loop_runner.sh --system-tracker
```

The off-Mini copy keeps the launch agents only, not these, which is fine:
the command writes them afresh from this Mac's paths. Undo:
`sudo ~/WebApps/spirality/scripts/install_loop_runner.sh --uninstall-system-tracker`.

**Good result:** `./scripts/install_loop_runner.sh --status` shows each lane
and the relay `loaded: yes`, the tracker `kind: system service`,
`answers: yes` and a `keys:` line, and `trust: yes`.

### 8. The lanes' Claude sign-in (Dane, only if it is gone)

The lanes read `CLAUDE_ACCOUNT` and that account's `CLAUDE_CODE_OAUTH_TOKEN_<ACCOUNT>`
(or the older plain `CLAUDE_CODE_OAUTH_TOKEN`) from Doppler, not from the Mac, so a
token made in the last year still works. Only if `npm run doctor` (step 9)
shows it MISSING, or the first lane pass fails to sign in:

```bash
claude setup-token
bash scripts/claude_token_to_doppler.sh
```

The first is a browser login; the second asks which account it is for, then
for the token without showing it, reads it back and offers to make that account
the lanes' (`bash scripts/claude_account_switch.sh <account>` does that later). Both are Dane's. The token bills whichever account the
browser is signed in to at claude.ai, so check that first
([LOOP_ENGINEERING.md](LOOP_ENGINEERING.md), "Which Claude account the lanes bill").

### 9. Check the keys (a session)

```bash
npm run doctor
```

**Good result:** every name `present`, exit 0. A name MISSING is a real
secret value only Dane can put in, on the Doppler dashboard, never by a
command (`DOCTRINE 4.1`).

### 10. Tailscale and the public route

The public route needs `tailscaled` running. It runs as Spirality's own
system service, `com.spirality.tailscaled` (`tailscaleLabel`), in
`/Library/LaunchDaemons`, which macOS starts at boot with nobody logged in
(SP-492). It runs `/opt/homebrew/opt/tailscale/bin/tailscaled` as the Mac's
own user, with its state in `~/.tailscale` and the socket `tailscaleSocket`
names (`~/.tailscale/tailscaled.sock`). Before SP-492 it was StarCaster's
desktop-session job `com.starcaster.tailscaled`, which stopped whenever the
desktop session ended (on 2026-12-01 a WindowServer hang took the public
address down until Dane logged in again). So on a new Mac:

1. **Dane** signs the new Mac in to Tailscale (a browser login). In a
   Terminal window, start Tailscale by hand on the same state folder and
   socket the service uses:
   `$(brew --prefix tailscale)/bin/tailscaled --tun=userspace-networking --statedir=$HOME/.tailscale --socket=$HOME/.tailscale/tailscaled.sock`;
   in a second window, `tailscale --socket ~/.tailscale/tailscaled.sock up`
   and the browser sign-in it opens. In the Tailscale admin page he removes
   the dead Mini and names the new machine `mac-mini`, so the public name
   `mac-mini.tail7fc5c6.ts.net` stays the same. Turning Funnel on for the
   machine, if the admin page asks, is his too. Then Control-C in the first
   window.
2. **Dane** makes it a system service (it needs his administrator password):
   `sudo ./scripts/install_tracker_funnel.sh --system-tailscale`. It writes
   the plist itself; nothing from the backup is needed for it. It checks the
   new copy comes up signed in as `mac-mini.tail7fc5c6.ts.net`, and takes
   itself back out, saying why, if not, or if the run is cut off part way
   (the window closed, Control-C); `~/loop-logs/spirality-tailscaled-switch.log`
   keeps what it did. The route is not on yet on a new Mac, so its status
   says `funnel: OFF` and it still ends `Done:`, naming the next step. Run
   without `sudo` it changes nothing and prints this command, which works
   from any folder.
3. **Dane** puts the route on (sessions are refused putting the tracker on
   the internet): `./scripts/install_tracker_funnel.sh`. It stops, saying
   why, if the tracker is not answering or `tailscaled` is not loaded.

**StarCaster's old job.** `--system-tailscale` stops any desktop-session job
that runs `tailscaled` on the same socket (on the Mini, StarCaster's
`com.starcaster.tailscaled`) and sets its plist aside in the log folder
(`~/loop-logs/spirality-tailscaled.set-aside.<its file name>`), because two
copies on one state folder fight. To bring it back:
`sudo ./scripts/install_tracker_funnel.sh --uninstall-system-tailscale`
removes the system service and puts the set-aside plist back, loaded (with
Dane logged in; it refuses otherwise, changing nothing). Never run
StarCaster's own `scripts/install_tailscale.sh` while the system service
runs: it would start a second copy.

**Good result:** `./scripts/install_tracker_funnel.sh --status` exits 0, and
`https://spirality.alphire.agency/` shows the sign-in screen.

### 11. Only if the public address changed

If the new machine could not keep the name `mac-mini` in Tailscale, the
public address is different. Then a pull request changes `trackerPublicUrl`
in `spirality.project.json` (and `trackerUrl`, if the Local hostname
changed), and the forwarding site is redeployed: `node
scripts/tracker_page_site.mjs`, then deploy `sites/tracker-page` again
([TRACKER_MVP.md](TRACKER_MVP.md), section "Running it", the **Undo**
paragraph after "Moving the name"). StarCaster's server on Vercel calls the old
address until its own setting changes too.

### 12. Check that alerts go out (a session)

```bash
npm run tracker:test-email
npm run tracker:test-text
```

**Good result:** the test email arrives in Dane's inbox and the test text on
his phone. The first text may make macOS ask whether Terminal (or `node`)
may control Messages: Dane answers Allow.

### 13. The first green lane pass

The relay wakes on its own within its wake time (ten minutes by default,
from the Settings page), and each lane starts a pass as soon as it is
loaded. Watch them:

```bash
./scripts/install_loop_runner.sh --status
tail -n 20 ~/loop-logs/spirality-relay.log
tail -n 20 ~/loop-logs/spirality-loop-build.log
```

**Good result:** a relay `END relay — pass complete (exit 0)` line, a
lane pass that reports normally (a claimed ticket, `queue empty` or
`WIP CAP REACHED`), the relay log's `check-in: pinged` line, and the page at
`http://mac-mini.local:4180` showing every project's tickets as they were on
the night of the backup.

The first night after, check the backup ran and reached GitHub:
`./scripts/install_loop_runner.sh --status` shows `off-Mini:` with an
`off-Mini copy OK` line under `tracker-backup`.
