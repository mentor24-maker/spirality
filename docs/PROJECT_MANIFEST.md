# A project's manifest: `spirality.project.json`

Every project Spirality builds keeps one file at the root of its repository,
`spirality.project.json`: who the project is. This document is the format of
that file, written once. Spirality owns it (`docs/INTEGRATION.md`, "1. A
manifest"); a project fills it in.

The reader is `lib/projectConfig.mjs`. It finds the file by walking up from
the folder a command runs in, checks every field below, and stops the caller,
naming the field and the file, when:

- a required field is missing;
- a field is there that this document does not list (a typo never quietly
  becomes "use some other project's queue");
- a value has the wrong kind (an id that is not digits, an address with a
  path in it);
- `manifestVersion` is missing or is not the version below.

`node scripts/project_config.mjs githubRepo`, run in the project's
repository, prints one value and exits non-zero naming the field if anything
in the file is wrong.

## The version

The current version is **2**.

Every manifest says which version it is written to, as its first field:

```json
{
  "manifestVersion": 2,
  ...
}
```

The version goes up by one whenever a **required** field is added, any field
is **removed**, or a field is **given a new meaning**. An **optional** field
with a default, which every existing manifest already satisfies by leaving it
out, is added to the current version instead and named under it below:
raising the version for one would make Spirality refuse every other project's
manifest, and stop its lanes, until each was edited for a field it does not
use. A change that only rewords this document leaves it alone. Raising it is one pull request that changes `MANIFEST_VERSION` in
`lib/projectConfig.mjs`, this document, and Spirality's own manifest; each
other project's manifest then gets its one-line change as a ticket in that
project's queue. Until it does, Spirality refuses to run that project's
lanes, and says which number it found and which it expects.

What each version added:

- **1** (SP-262, 2026-11-12): the format as first written.
- **2** (SP-264, 2026-11-12): `applicationChecks`. A version 1 manifest
  becomes version 2 by changing its first line alone: the new field is
  optional.
  - Added to version 2 later, both optional (SP-395, 2026-11-19):
    `lanePauseCommand` and `laneEnv`. A version 2 manifest needs no change.
  - Added to version 2 later, optional (SP-396, 2026-11-19):
    `usageLimitSleep`. A version 2 manifest needs no change.
  - Added to version 2 later, optional (SP-851, 2026-12-29):
    `audit`. A version 2 manifest needs no change.
  - Added to version 2 later, optional (SP-397, 2026-11-19):
    `laneHeartbeatCommand`. A version 2 manifest needs no change.
  - Added to version 2 later, optional (SP-442, 2026-11-30): `server`. A
    version 2 manifest needs no change.
  - Added to version 2 later, optional (SP-450, 2026-11-30):
    `checkInUrlKey`. A version 2 manifest needs no change.
  - Added to version 2 later, both optional (SP-465, 2026-11-30):
    `dopplerOperatorConfig` and `dopplerLaneTokenFile`. A version 2 manifest
    needs no change.
  - Added to version 2 later, optional (SP-534, 2026-12-07): `sqlPaths`. A
    version 2 manifest needs no change.
  - Added to version 2 later, optional (SP-682, 2026-12-22):
    `productionSql`. A version 2 manifest needs no change.
  - Added to version 2 later, optional (SP-629, 2026-12-17): `cardChecks`. A
    version 2 manifest needs no change.
  - Added to version 2 later, optional (SP-662, 2026-12-21):
    `rebuildableIgnored`. A version 2 manifest needs no change.
  - Added to version 2 later, optional (SP-812, 2026-12-28):
    `slimmableFolders`. A version 2 manifest needs no change.
  - Added to version 2 later, optional (SP-664, 2026-12-21):
    `tempLeftoverPrefixes`. A version 2 manifest needs no change.
  - Added to version 2 later, both optional (SP-870, 2026-12-30):
    `sharedRulebook` and `rulebookCommit`. A version 2 manifest needs no change.

## What each entry below says

- **Kind**: what the value looks like.
  - *id*: digits, written as a number or a string (`"901418065068"` or
    `901418065068`); it always comes back as a string.
  - *text*: a non-empty string.
  - *slug*: a short lower-case name: letters, digits and dashes.
  - *list of text*: a JSON list of non-empty strings.
  - *address*: an `http://` or `https://` address with nothing after the
    host and port (no path, query or sign-in).
  - *true or false*: the JSON word `true` or `false`, never in quotes.
- **Required**: *yes* means the file is refused without it. *no* means it may
  be left out, and then has the default shown.
- **Overridden by**: an environment variable (from Doppler) that, when set,
  wins over the file. Most fields have none.
- **Example**: Spirality's own value, unless it says otherwise.
- **Leaving the manifest**: a field marked this way is a fact about the
  machine or about ClickUp, not about the project. `docs/INTEGRATION.md` says
  it is not the project's to know, and a later ticket moves it out; until
  then it stays, and works as described.

## The fields

### `manifestVersion`

The version of this format the file is written to (see "The version").

- **Kind**: a whole number, exactly the current version (`"1"` as a string is
  refused).
- **Required**: yes
- **Example**: `1`

### `workspaceId`

The ClickUp workspace every ClickUp request runs in. A project that never
used ClickUp writes `"0"`.

- **Kind**: id
- **Required**: yes
- **Overridden by**: `CLICKUP_WORKSPACE_ID`
- **Example**: `"0"` (StarCaster's, from its ClickUp days: `"90141423066"`)
- **Leaving the manifest**: a ClickUp-era id.

### `spaceId`

The ClickUp space that holds the project's lists. `"0"` when there is none.

- **Kind**: id
- **Required**: yes
- **Overridden by**: `CLICKUP_SPACE_ID`
- **Example**: `"0"`
- **Leaving the manifest**: a ClickUp-era id.

### `loopQueueListId`

The ClickUp Loop Queue list the loops drained. On the tracker, this value
stands for the tracker project; `"0"` is fine.

- **Kind**: id
- **Required**: yes
- **Overridden by**: `CLICKUP_LOOP_QUEUE_LIST`
- **Example**: `"0"`
- **Leaving the manifest**: a ClickUp-era id.

### `operatorUserId`

The operator's seat: every hand-off to the operator assigns it. On the
tracker, the operator's actor id.

- **Kind**: id
- **Required**: yes
- **Overridden by**: `CLICKUP_OPERATOR_ID`
- **Example**: `"1"`

### `machineUserId`

The machine's seat, never assigned a ticket. On the tracker, the project's
`loop-build` actor id.

- **Kind**: id
- **Required**: yes
- **Overridden by**: `CLICKUP_MACHINE_ID`
- **Example**: `"2"`

### `githubRepo`

The GitHub repository pull requests go to.

- **Kind**: text, written `owner/name`
- **Required**: yes
- **Example**: `"mentor24-maker/spirality"`

### `dopplerProject`

The Doppler project that holds the project's keys.

- **Kind**: text
- **Required**: yes
- **Example**: `"spirality"`

### `dopplerConfig`

The config inside that Doppler project the loops use.

- **Kind**: text
- **Required**: yes
- **Example**: `"dev"`

### `dopplerOperatorConfig`

The config, in the same Doppler project, that holds the operator's own
tracker sign-in (`TRACKER_TOKEN_OPERATOR`) on its own (SP-465). The lanes
reach `dopplerConfig` only (see `dopplerLaneTokenFile`), so a sign-in kept
here is out of their reach: no lane can post as the operator.
`npm run tracker:test-text`, `npm run tracker:signins` and `npm run doctor`
look for the operator's sign-in here once this is set. While the config does
not exist yet (the script has not run), the first two fall back to the copy
in `dopplerConfig`, with a `warning:` line, and doctor marks any copy left in
`dopplerConfig` `MUST GO`.
`scripts/move_operator_token.sh` makes the config (a branch config of
`dopplerConfig`'s environment, so its name starts with that environment and
an underscore), moves the sign-in into it and reads every step back.

- **Kind**: text; `null` is the same as left out
- **Required**: no (only the project that runs the tracker has an operator
  sign-in)
- **Default**: none (`null`): the operator's sign-in is read from
  `dopplerConfig`, as before
- **Example**: `"dev_operator"`

### `dopplerLaneTokenFile`

A file, outside the repository, holding a Doppler service token that reads
`dopplerConfig` and nothing else (SP-465). `scripts/loop_runner.sh` hands it
to each lane pass as `DOPPLER_TOKEN`, so the pass's Doppler commands (the
door's `doppler run`) reach only the lanes' own config, even though this
machine's own Doppler login reaches every config. The runner's own read of
the lanes' Claude sign-in still uses the machine's login. A leading `~/` is
the home folder. For Spirality's own lanes `scripts/move_operator_token.sh`
makes the token and writes the file; for every other project
`scripts/scope_project_lanes.sh` does (SP-608), at
`~/.config/spirality/<projectSlug>-lanes.doppler-token`, and the project's
manifest names that path. Either way the file is readable by its owner only.

The setting is read again at the start of every pass, after the pass pulls
`main` (SP-654), so a merged change to it, and the file's own contents, take
effect on the next pass with no restart. If a pass cannot read the manifest,
its log says so and the runner keeps the path from the last good read; it
never falls back to the machine's own login on its own.

When the file is named but missing or empty, the pass runs on the machine's
own Doppler login, as before, and the log says so in a line starting
`LANE DOPPLER NOT SCOPED`; a lane never stops for it. A project that names
no file while Spirality's own manifest names a `dopplerOperatorConfig` gets
the same line every pass: its passes can still reach that config through
the machine's login (docs/ONBOARDING_A_PROJECT.md, "Gap: another project's
lanes are not scoped yet").

- **Kind**: text; `null` is the same as left out
- **Required**: no
- **Default**: none (`null`): passes use the machine's own Doppler login
- **Example**: `"~/.config/spirality/spirality-lanes.doppler-token"`

### `dopplerWriteTokenFile`

A file, outside the repository, holding a Doppler service token with **write**
access to `dopplerConfig` (SP-642). Only the tracker server reads it, and only
for the Settings page's AI Account section, which sets `CLAUDE_ACCOUNT` and
stores or deletes an account's sign-in (SP-798).
The lanes' own token (`dopplerLaneTokenFile`) is read-only and stays that way.
A leading `~/` is the home folder; the file is readable by its owner only and
holds one word. When it is not named, missing or empty, the page shows the
account in use and says the switch is not set up; nothing else changes. The
file is read each time the control is read or used, so a token made after the
server started turns it on with no restart.

- **Kind**: text; `null` is the same as left out
- **Required**: no
- **Default**: none (`null`): switching and adding accounts is off
- **Example**: `"~/.config/spirality/spirality-switch.doppler-token"`

### `ownLanes`

The decision that says this project runs its own lanes (SP-636), such as
`"WC-278"` for WaveCenter, where Dane decided it stays separate from
Spirality and reaches the tracker only through its API. With it set,
`scripts/install_loop_runner.sh` refuses `--install`, `--uninstall` and
`--rename-from` for the project (exit 2, with or without `--take-over`),
`npm run clickup -- release name` refuses to name it a release (exit 2), and
`scripts/scope_project_lanes.sh` leaves it out and makes no token. It does
**not** stop Spirality's hourly worktree clean-up of the project's finished
folders (SP-807). The key
belongs in the project's own manifest, filed through its own queue.

- **Kind**: text, the ticket id of the decision; `null` is the same as left out
- **Required**: no
- **Default**: none (`null`): Spirality's tools treat the project as before
- **Example**: `"WC-278"`

### `launchdPrefix`

The start of every launchd label (the name macOS gives a background job) the
lane installer makes for this project.

- **Kind**: text
- **Required**: yes
- **Example**: `"com.spirality"`

### `logDir`

The folder the lanes write their logs and locks to. A leading `~/` is the
home folder.

- **Kind**: text
- **Required**: yes
- **Example**: `"~/loop-logs"`

### `mergePhrases`

What the operator writes on a ticket to mean "merge this". A comment matches
when it is one of these as a whole, with both sides lower-cased, runs of
spaces made one, and emphasis and closing punctuation dropped, so casing and
punctuation here do not matter. Each must hold a letter or digit.

- **Kind**: list of text, at least one
- **Required**: yes
- **Example**: `["merge", "merge it", "ship it", "approve"]`

### `governancePaths`

Files and folders a loop may not change unattended, and no auto-merge lane may
carry, on top of the floor every project shares (`lib/autoMergeLane.js`). An
entry ending `/` is a folder; a bare name is that file, or that module and its
test, in any folder; any other path is one file.

- **Kind**: list of text (may be empty)
- **Required**: yes
- **Example**: `["CLAUDE.md", "docs/LOOP_ENGINEERING.md", "docs/DOCTRINE.md", ".claude/skills/", ".claude/settings.json", ".github/workflows/"]`

### `sqlPaths`

The folders holding database files the operator runs by hand. A pull request
that adds or changes a `.sql` file in one cannot reach `Ready to launch` on a
card without that file's run block (`DOCTRINE 6.5`). Left out or empty, every
`.sql` file in a pull request counts.

- **Kind**: list of text (may be empty)
- **Required**: no
- **Default**: `[]`
- **Example** (not Spirality's): `["docs/SQL"]`

### `productionSql`

How Spirality reads which of the project's database files have not run on
production (`lib/productionSql.mjs`, `LOOP_CONTRACT.md` "Which database files
have not run on production"). It reads only. Every value is a name, never a
secret: the database access token and the database's project reference sit in
Doppler under the two key names written here. With the `sqlPaths` folders set
but no `productionSql`, the answer is "cannot tell", never "none".

- **Kind**: object `{ history, dopplerProject, dopplerConfig, tokenKey, refKey }`, plus an optional `explained`
  - `history`: how production records what has run. `"supabase-migrations"`
    (the `supabase_migrations.schema_migrations` table) or `"plain-files"`
    (hand-run files with no history: production's tables and columns are
    checked against what the files declare, `LOOP_CONTRACT.md`).
  - `explained` (`"plain-files"` only): an object of file path to the reason
    the file is deliberately not run, e.g. `{"db/old.sql": "its reader was removed"}`.
    A reason is required; the file is still listed in the answer.
  - `dopplerProject`, `dopplerConfig`: where the two keys live.
  - `tokenKey`, `refKey`: the key names (capitals, digits, underscores).
- **Required**: no
- **Default**: `null` (no reader)
- **Example** (not Spirality's): `{"history": "supabase-migrations", "dopplerProject": "example", "dopplerConfig": "prd", "tokenKey": "EXAMPLE_ACCESS_TOKEN", "refKey": "EXAMPLE_PROJECT_REF"}`

### `rebuildableIgnored`

Files git ignores that the worktree clean-up may delete with a finished work
folder (SP-662, `docs/LOOP_ENGINEERING.md`, "Which leftover worktrees can
go"). `node_modules`, `.DS_Store` and `coverage` are always rebuildable. An
entry with no `/` matches that name at any depth; one with a `/` matches from
the checkout's top and everything under it; `*` stands for any part of one
name. With the list written, a merged pull request's folder holding any other
ignored file is kept, and the log names the file. With no list, ignored files
are deleted with the folder as before, and the log says they were not checked
and names them.

- **Kind**: list of text (may be empty); `null` is the same as left out
- **Required**: no
- **Default**: none (`null`): ignored files are not checked
- **Example**: `["*.log", "dist"]`

### `slimmableFolders`

Build-output folders (git-ignored, rebuilt by the project's own install or
build) that the disk manager may delete from an idle worktree when free space
runs low (SP-812, `docs/LOOP_ENGINEERING.md`, "Slimming"). `node_modules`,
`.next`, `.nuxt`, `.turbo` and `.svelte-kit` are always on the list. Same
matching as `rebuildableIgnored`. Never `.env*` or `supabase/`, whatever is
listed. A folder that is not packages or build output (a link to a hosting
project, say) does not belong here.

- **Kind**: list of text (may be empty)
- **Required**: no
- **Default**: `[]` (the built-in names only)
- **Example**: `["dist", "build"]`

### `tempLeftoverPrefixes`

The name starts of the temporary folders this project's own tests and scripts
make in the machine's temporary folder, so Spirality's daily sweep
(`docs/LOOP_ENGINEERING.md`, "The temporary-folder sweep") may remove the ones
left behind. Write each start as the code writes it, dash or dot included
(`"media-intake-"`). The sweep removes an entry only when its name is a listed
start followed by exactly six letters or digits (the ending the folder-making
call adds), it sits directly in the temporary folder, belongs to this user, is
not a link, nothing in it changed for 24 hours and no running program uses it.
A very common word is safe to list because the six-character ending is always
required. A start needs a letter first and 3 characters at least; a list the
sweep cannot use is named in its log and ignored. With no list, the project is
simply not swept.

- **Kind**: list of text (may be empty)
- **Required**: no
- **Default**: `[]` (not swept)
- **Example** (not Spirality's, whose own starts are in `lib/tempLeftovers.js`): `["media-intake-", "door-"]`

### `autoMergeLanes`

The lanes allowed to merge without the operator's word. Empty means none.
Which lanes, if any, is the operator's decision.

- **Kind**: list of text (may be empty)
- **Required**: yes
- **Example**: `[]`

### `operatorName`

What the loops call the operator in anything the operator reads.

- **Kind**: text
- **Required**: yes
- **Example**: `"Dane"`

### `projectSlug`

The project's short name: in log and lock file names, in the sender tag a
loop signs its posts with (`[CC-<slug>]`), and as the tracker project's slug.

- **Kind**: slug
- **Required**: yes
- **Example**: `"spirality"`

### `laneName`

The short name the project's lanes put on every file they keep in the log
folder: each lane's log, lock and wake file, the relay's tick files, the sync
lock, the stand-down and policy files, the watchdog stamps. Left out, it is
`projectSlug`, so a project that writes none keeps its present file names.

It exists because the two names are not equally free. `projectSlug` names the
tracker project and builds every ticket id, so it can never be renamed; the
lane name only names files, so a project can change it (and move its files,
which is its own step) while its tickets stay where they are. Spirality's own
installer refuses a project whose lane name is Spirality's own, so two
projects can never share a log or a lock (its slug and lane name are each checked against both of Spirality's).

Write it only for a project whose lanes run from Spirality. A project still
on a wizard copy of the loop refuses keys it does not know, so a `laneName`
there would stop its lanes. So does a project whose lanes run from a Spirality
release checkout (`~/loop-logs/releases/last-<project>`): that release's
`lib/projectConfig.mjs` refuses unknown keys too, so name a release that has
this change first, then write `laneName`.

- **Kind**: slug
- **Required**: no
- **Default**: the value of `projectSlug`
- **Example**: `"phoebe"`

### `legacyMachinePrefixes`

Comment prefixes the project's loops used before the `[machine]` stamp
existed, still in its old ClickUp history, so the loops can tell their own old
comments from the operator's. A new project: `[]`.

- **Kind**: list of text (may be empty)
- **Required**: yes
- **Example**: `[]`

### `projectScripts`

The project's own scripts that Spirality's wiring tests read, as paths
relative to the repository root. The names it may hold are `door`,
`busRelayInstaller`, `buildSkill`, `reviewSkill`, `loopDoc`,
`automergeReachCheck`, `preflightRunner`, `repairRunner`, `busRelayRunner`,
`reconcileScript`, and `gates` (a folder); see `lib/projectScripts.js`.

- **Kind**: an object of name to path (may be `{}`)
- **Required**: yes
- **Example**: `{}`

### `tracker`

Which tracker the loops talk to: `"clickup"`, or `"api"`, the tracker's own
web API on the Mini. With `"api"`, `operatorUserId` and `machineUserId` are
the tracker's actor ids and `projectSlug` is its project slug; the loops'
tokens come from Doppler, never from this file. A new project: `"api"`.

- **Kind**: `"clickup"` or `"api"`
- **Required**: no
- **Default**: `"clickup"`
- **Example**: `"api"`

### `trackerPrefix`

The start of every ticket id in the tracker (`SP-12`): capital letters and
digits, beginning with a letter.

- **Kind**: text, capital letters and digits
- **Required**: no
- **Default**: none (`null`)
- **Example**: `"SP"`

### `trackerPort`

The port the tracker service listens on. Only the project whose lanes run the
tracker sets it; a project that uses Spirality's tracker leaves it out, so the
installer installs no second tracker.

- **Kind**: a port number, 1 to 65535
- **Required**: no
- **Default**: none: this project runs no tracker service
- **Example**: `4180`
- **Leaving the manifest**: a fact about the machine.

### `trackerHost`

The address the tracker service listens on: `"127.0.0.1"` (that machine only)
or `"0.0.0.0"` (every machine on the home network). Used only with
`trackerPort`.

- **Kind**: text
- **Required**: no
- **Default**: `"127.0.0.1"`
- **Example**: `"0.0.0.0"`
- **Leaving the manifest**: a fact about the machine.

### `trackerDataDir`

The folder that holds the tracker's database and its nightly backups. Needed
whenever `trackerPort` is set. A leading `~/` is the home folder.

- **Kind**: text
- **Required**: no (but needed with `trackerPort`)
- **Default**: none (`null`)
- **Example**: `"~/spirality-tracker"`
- **Leaving the manifest**: a fact about the machine.

### `trackerUrl`

The tracker's address for the operator's browser and the hand-over email.
Required when `tracker` is `"api"`.

- **Kind**: address
- **Required**: no (but needed when `tracker` is `"api"`)
- **Default**: none (`null`)
- **Overridden by**: `TRACKER_URL`
- **Example**: `"http://mac-mini.local:4180"`
- **Leaving the manifest**: a fact about the machine.

### `trackerApiUrl`

The address the loops themselves call. On the machine the tracker runs on,
its own `.local` name may not resolve for Node, so this is that machine's own
address.

- **Kind**: address
- **Required**: no
- **Default**: the same as `trackerUrl`
- **Overridden by**: `TRACKER_API_URL`
- **Example**: `"http://127.0.0.1:4180"`
- **Leaving the manifest**: a fact about the machine.

### `trackerPublicUrl`

The tracker's address on the internet, through Tailscale Funnel, for an
outside site's server to call (SP-152). Always https, on port 443, 8443 or
10000 (none written means 443). Only the project that runs the tracker sets
it. `scripts/install_tracker_funnel.sh` puts the route on.

- **Kind**: an https address on a Funnel port; `null` is the same as left out
- **Required**: no
- **Default**: none: the tracker is not published
- **Example**: `"https://mac-mini.tail7fc5c6.ts.net:8443"`
- **Leaving the manifest**: a fact about the machine.

### `trackerPageUrl`

The https name people outside the home network open the tracker's page by
(SP-164), through a small forwarding site made from `trackerPublicUrl`
(`docs/TRACKER_MVP.md`, "The page's own name"). Invite and reset emails link
there when it is set, else to `trackerUrl`. Set it only once the name answers
with the tracker's sign-in screen.

- **Kind**: an https address; `null` is the same as left out
- **Required**: no
- **Default**: none (`null`)
- **Example**: `"https://spirality.alphire.agency"`
- **Leaving the manifest**: a fact about the machine.

### `tailscaleLabel`

The launchd label of the job that keeps Tailscale running on the tracker's
machine. `scripts/install_tracker_funnel.sh --status` checks it is loaded,
and `sudo scripts/install_tracker_funnel.sh --system-tailscale` installs it
as a system service under this label, which macOS starts at boot with nobody
logged in (SP-492). Until then `--status` also finds a desktop-session job
that runs `tailscaled` on the same socket, whatever its label, and says it
stops with the desktop session.

- **Kind**: text; `null` is the same as left out
- **Required**: no (but needed by the Funnel script)
- **Default**: none (`null`)
- **Example**: `"com.spirality.tailscaled"`
- **Leaving the manifest**: a fact about the machine.

### `tailscaleSocket`

The socket Tailscale's background half listens on, on the tracker's machine
(it runs without root). A leading `~/` is the home folder. Its folder is
also where `tailscaled` keeps its saved state (the sign-in, the machine's
Tailscale name and the Funnel routes): the system service runs with
`--statedir` set to it, so moving to the system service needs no new sign-in.

- **Kind**: text; `null` is the same as left out
- **Required**: no (but needed by the Funnel script)
- **Default**: none (`null`)
- **Example**: `"~/.tailscale/tailscaled.sock"`
- **Leaving the manifest**: a fact about the machine.

### `busProject`

The tracker project that is this project's bus (SP-24): its standing "Team
chat" ticket takes the alarms and reports `npm run clickup -- bus-post`
sends, and `bus-read` reads them back.

A project is normally **its own bus** (SP-356): `busProject` is the
project's own `projectSlug`, and the setup wizard writes that for a project
with a bus. The bus is then its noticeboard tickets only (Team chat, and any
ticket tagged `noticeboard`), each in Live, which no loop claims from;
`bus-read` reads their comments and never the work beside them. A project
set up before then may still name a second tracker project, `"<slug>-bus"`;
there every ticket is the bus, and no loop claims from it.

- **Kind**: slug; `null` is the same as left out
- **Required**: no
- **Default**: none: the project has no bus
- **Example**: `"spirality"` for Spirality's own queue (SP-359), `"starcaster"` for StarCaster's

### `projectLanes`

Lanes of the project's own, run by `scripts/loop_runner.sh` beside the
built-in ones (`loop-build`, `loop-review`, `loop-intake`, `relay`), each
named like a skill: lower-case words joined by single dashes, none listed
twice. Each gets its own tracker sign-in, its token in Doppler as
`TRACKER_TOKEN_<LANE>` (dashes to underscores, capitals). A lane not listed
has no sign-in and its passes are refused. The names `operator`,
`loop-build`, `loop-review`, `loop-intake`, `relay`, `hand-run` and `name` are
taken.

The tracker cannot read this file, so `npm run clickup -- project-lanes`
sends it the list (SP-401), checked with the same rule and read back. Each
lane it keeps gets its own pause switch on the project's Settings page,
`paused.<lane>` (titled `<lane> Paused`, under Pause and Resume), which the
lane's runner obeys beside the whole-pipeline switch. Until the list is sent,
the lane obeys the whole-pipeline switch alone (SP-400). Send it again after
any change to this list: a lane dropped from it loses its switch.

- **Kind**: list of lane names
- **Required**: no
- **Default**: `[]`
- **Example**: `["loop-handoff"]` (Spirality has none)

### `preMergeCommand`

The project's own step in the relay's merge (SP-185): a command, the program
then each argument as its own string (no shell), run from the repository root
once every check says "merge" and before the pull request merges. It is told
`LOOP_PR_NUMBER`, `LOOP_PR_URL`, `LOOP_HEAD_SHA`, `LOOP_BASE_BRANCH`,
`LOOP_TICKET_ID` and `LOOP_DATABASE_FILES` (the pull request's database files,
one path per line, empty for none; a check step must only read the live
database and never run SQL; with database files and no step the merge note
says nothing checked them, SP-655). Exit 0 merges; any other exit, or running past its time
limit, merges nothing (`docs/LOOP_CONTRACT.md`, "A project's own pre-merge
step"). The step gets 10 minutes or what is left of the relay's pass (less a
minute kept back to write the refusal), whichever is shorter; with under 90
seconds of the pass left it waits for the next pass (SP-483).

- **Kind**: list of text, the program first, at least one; `null` is the same
  as left out
- **Required**: no
- **Default**: none: no step
- **Example**: `["node", "scripts/apply_migrations.mjs"]` (Spirality has none)

### `applicationChecks`

The project's own health checks (SP-264, `docs/INTEGRATION.md`, "3.
Application checks"): checks that watch the application, not the pipeline.
Spirality runs the ones that are due (`npm run app-checks`) and posts what
changed to the project's bus. Each entry is an object:

| Field | Required | What it is |
|---|---|---|
| `name` | yes | a short slug (`site-import-watch`), unique within the list |
| `command` | yes | the shell command, one string, run from the folder holding this manifest |
| `everyMinutes` | yes | a whole number, 10 or more (the relay ticks every 10 minutes) |
| `alarm` | no, default `true` | `true`: a failure is posted starting `ALARM:` (texted); `false`: a plain post |
| `timeoutSeconds` | no, default `60` | a whole number from 1 to 300; past it the command is stopped |

The command exits 0 when all is well, and non-zero printing one line saying
what is wrong. It posts nothing and calls nothing of Spirality's; it is not
given the tracker's sign-in. Only the first line it prints is posted.

A wrong entry (a missing or unknown field, a name listed twice,
`everyMinutes` under 10) is refused, naming the entry and the field. A list
with any check in it needs `busProject`: without a bus, what the checks find
would have nowhere to post. It needs `"tracker": "api"` too: the bus is a
tracker project, so on a ClickUp project every post would be refused.

- **Kind**: a list of the objects above
- **Required**: no
- **Default**: `[]`
- **Example**: `[{ "name": "broken-links", "command": "node scripts/broken_links.mjs", "everyMinutes": 60, "alarm": false }]` (Spirality has none)

### `cardChecks`

The project's own read-only facts that a ticket's card can wait on (SP-629,
`docs/LOOP_CONTRACT.md`, "A card names a check"). A card says `Check: project
<name>` above its `Your move:` line; the relay runs the named command on its
passes and, when it exits 0, moves the ticket on without his reply. The card
carries a name only, never a command or an argument, so text on a ticket can
never make the relay run anything: the command comes from this file on the
project's `main`. Each entry is an object:

| Field | Required | What it is |
|---|---|---|
| `name` | yes | a short slug (`db-file-run`), unique within the list |
| `command` | yes | the program, then each argument, as separate strings (no shell), run from the project's checkout |
| `timeoutSeconds` | no, default `20` | a whole number from 1 to 60; past it the command is stopped and counts as "cannot tell" |

The command **must only read**: it changes nothing and calls nothing of
Spirality's, and it is not given the tracker's sign-in. It exits 0 when the
fact is true, 3 when it is not true yet, and anything else means "cannot
tell" (so does a time-out, or a command that cannot start). Only exit 0 moves
a ticket; anything else leaves it with him and his button in place. Only the
first line it prints is ever shown, with secret values hidden.

A wrong entry (a missing or unknown field, a command written as one string, a
name listed twice, a time limit over 60) is refused, naming the entry and the
field. `ask` refuses a card naming a check this list does not have.

- **Kind**: a list of the objects above
- **Required**: no
- **Default**: `[]`
- **Example**: `[{ "name": "db-file-run", "command": ["node", "scripts/has_run.mjs", "0042_add_assets"] }]` (Spirality has none)

### `lanePauseCommand`

The project's own pause switch for its lanes (SP-395), for a project that
already has one of its own besides the Settings page's switches. A command,
the program then each argument as its own string (no shell), run by
`scripts/loop_runner.sh` in the project's checkout before every pass, just
after the pull and just before the Settings page's pause check. It is given
the project's `laneEnv`.

Exit 0 means run. Any other exit means paused: so does a command that cannot
start, one still running after 2 minutes (it is stopped), and a manifest that
cannot be read at that moment, so a broken switch stops passes rather than
letting them through. A paused lane logs one line naming the command, its exit
and the first line it printed, then a dated `PAUSED` line (the heartbeat reads
it as the lane alive), and sleeps its usual wake time. A pass already running
is never stopped: the switch is asked between passes.

- **Kind**: list of text, the program first, at least one; `null` is the same
  as left out
- **Required**: no
- **Default**: none: only the Settings page's switches are asked
- **Example**: `["npm", "run", "pipeline", "--", "check"]` (a project whose
  own pause check exits 3 when paused; Spirality has none)

### `laneEnv`

Settings the project's lanes give every pass (SP-395), and
`lanePauseCommand`: an object of variable name to plain text. They are handed
to those two programs alone, never set in the runner itself, so nothing here
can change the runner's own lock, log or folders, or what Spirality's own
steps (the pull, `npm ci`, the Settings page's checks) see. Read before every
pass, so a change takes effect at the next one; a manifest that cannot be
read then counts as paused, like `lanePauseCommand`. The runner's log names
the variables when they first reach a pass or change, never their values.

This file is public, so nothing here is ever a secret: a name that reads like
one (holding the word `TOKEN`, `SECRET`, `PASSWORD`, `PASSWD`, `KEY`, `AUTH`,
`CREDENTIAL` or `CREDENTIALS` between underscores) is refused, and secrets
come from Doppler. A name is capital letters, digits and underscores,
starting with a capital. Names the runner, git, node or the shell already set
are refused too, and so are the shell's read-only names and the ones that
change how a shell or program behaves: `PATH`, `HOME`, `USER`, `LOGNAME`,
`SHELL`, `TMPDIR`, `PWD`, `OLDPWD`, `IFS`, `LANG`, `TZ`, `UID`, `EUID`,
`PPID`, `SHELLOPTS`, `BASHOPTS`, `ENV`, `POSIXLY_CORRECT`, `CDPATH`, `PS4`,
`GLOBIGNORE`, and any starting `LOOP_`, `TRACKER_`, `SPIRALITY_`, `CLAUDE_`,
`ANTHROPIC_`, `DOPPLER_`, `GIT_`, `GH_`, `NODE_`, `NPM_`, `RUN_WITH_`,
`BASH_` (`BASH_ENV`, `BASH_XTRACEFD`), `LC_`, `DYLD_` or `LD_`. A
value is one line of text. A wrong entry is refused, naming it.

- **Kind**: an object of name to text
- **Required**: no
- **Default**: `{}`
- **Example**: `{ "EXAMPLE_CALLER": "scheduled" }` (a project whose own
  scripts leave a shared reserve to the sessions a person is talking to when
  they run in the background; Spirality has none)

### `audit`

Settings for the monthly audit (SP-851, `docs/LOOP_CONTRACT.md` "A monthly
audit card").

- **Required**: no
- **Default**: `{ "changesOnly": false }`
- **Field `changesOnly`**: `true` or `false`. With it `true` a light or
  standard audit is told to read only what changed since the last audit (the
  last 30 days of changes when there is none), and the monthly card never
  recommends deep. Spirality's own manifest turns it on, because engineering
  rule 9 allows a deep audit of Spirality only when Dane asks for one; he can
  still choose it on the card.
- **Example**: `{ "changesOnly": true }`

### `usageLimitSleep`

Whether the project's lanes sleep through a Claude usage limit instead of
retrying into it (SP-396, moved from StarCaster's runner, where a closed
window at 2:05am on 2026-09-02 took three passes in a row). With it `true`,
`scripts/loop_runner.sh`:

- hands every pass that exits non-zero to `scripts/loop_runner_delay.mjs`,
  which reads that pass's own lines for Claude's "hit your … limit · resets
  <time>" message. A pass that exited 0 is never read this way, so a pass
  that only writes about limits never backs the lane off;
- on a limit, logs `usage limit — sleeping <n>s` and sleeps until the stated
  reset plus two minutes, longer than the lane's wake time if need be, and
  records the limit in `<logDir>/<projectSlug>-standdown` for the project's
  other lanes. A reset given as a time only (the daily session limit,
  "resets 2:50am") is never obeyed past 8 hours. A reset that names its date
  (the weekly limit, "resets Nov 22 at 5pm (America/Denver)", SP-484) can
  pause the lane up to 7 days and an hour. Further than either, a date
  already past, or a reset that cannot be read, sleeps half an hour and
  reads the next pass again. The stand-down file still holds the other lanes
  for at most 8 hours, so after that each makes one pass, meets the same
  limit and sleeps the rest of the week on its own reading. The lane keeps
  beating while it sleeps: every 15 minutes it writes a dated `SKIP` line
  ("usage limit, <n>s left until it resets") and the project's stood-down
  beat, so the heartbeat never calls a lane held for days quiet and texts a
  false ALARM (SP-484). A wake from the tracker page ends any sleep early;
- before every pass, after the pause checks, asks `scripts/loop_policy.mjs
  check`: while that stand-down holds, or inside a quiet window written in
  `<logDir>/<projectSlug>-loops.policy`, it starts no pass and logs why,
  asking again within 15 minutes.

A limit that names one model ("You've hit your Fable limit", SP-762) is not
the account's: with `usageLimitSleep` on the runner marks that model on that
account in `<logDir>/<projectSlug>-claude-accounts`, writes no stand-down, and
holds back only the lanes whose model is out, which try another stored account
first and otherwise wait, checking every 15 minutes (`docs/LOOP_ENGINEERING.md`,
"A limit on one model holds back only the lanes on that model").

Both files are the project's own, like every file its lanes keep, so one
project's limit never sleeps another project's lanes. Delete the stand-down
file to lift it early. A guard that cannot run or answers nothing never stops
the lane: that pass is counted as blocked and the lane sleeps its usual wake
time. With it `false`, the runner does none of this.

- **Kind**: true or false
- **Required**: no
- **Default**: `false`
- **Example**: `true` (a project that moved from its own runner, which had
  this guard; Spirality's own lanes have it on since SP-484, after 391 of
  their passes retried into one weekly limit on 2026-11-15)

### `sharedRulebook`

The shared UX rulebook every Alphire app follows (SP-870, `docs/LOOP_CONTRACT.md`,
"A rulebook catch-up ticket"). Set only in Spirality's own file: each project's
relay reads it from the Spirality copy it runs from. An object:

| Field | What it is |
|---|---|
| `name` | the rulebook's display name, used in ticket names |
| `repo` | its GitHub repository, `owner/name` |
| `files` | the files that matter to an app (1 to 20 paths, such as `css/tokens.css`); a change to any other file in that repository files nothing |

A wrong entry is refused naming the field. With no `sharedRulebook` the check
says so in one line and does nothing.

- **Kind**: an object
- **Required**: no
- **Default**: none
- **Example**: `{ "name": "Alphire UX", "repo": "Alphire-AI-Agency/alphire-ux", "files": ["css/tokens.css", "docs/RULEBOOK.md"] }`

### `rulebookCommit`

The full commit of the shared rulebook this project's copy matches, or `"none"`
for a project that does not follow it. The relay's rulebook check (SP-870)
compares it with the newest commit and files one catch-up ticket when the
named files differ. A project with none recorded is asked, by one ticket, to
record it. The project's own test reads it from here instead of keeping a
second copy.

A project must run a Spirality release that knows this setting before it
writes it: an older release's `lib/projectConfig.mjs` refuses an unknown key
and that project's lanes stop. Name a release that has this change first
(`npm run clickup -- release name`), then write `rulebookCommit`.

- **Kind**: 40 lower-case hex characters, or `"none"`
- **Required**: no
- **Default**: none (the project is asked to record one)
- **Example**: `"645b647abfc026788b9220ad39cb2d42da56ae8b"`

### `laneHeartbeatCommand`

The project's own heartbeat (SP-397), for a project whose watchdog reads beats
its own command records, as StarCaster's does. A command, the program then
each argument as its own string (no shell), run by `scripts/loop_runner.sh` in
the project's checkout once every turn of the loop, given the project's
`laneEnv`. The runner adds `--role <skill>` (`loop-build`, `loop-review`, …)
and, for anything but a pass that ran, one of these and a sentence saying why:

- `--stood-down "<why>"`: the lane was paused (the project's own
  `lanePauseCommand`, or the Settings page), a usage limit another lane
  recorded or a quiet window held it (`usageLimitSleep`), or a usage limit
  closed the pass;
- `--blocked "<why>"`: the pass exited non-zero for any other reason, or no
  Spirality release could be readied for it;
- `--timed-out "<why>"`: the pass's time limit stopped it.

A pass that ran, and a turn skipped because the queue was empty, get no flag:
the lane is alive and did what there was. The beat runs under a 60-second
limit and its output goes to the lane's log. A beat that fails, runs past the
limit, or whose manifest cannot be read at that moment is one log line and is
lost: it never changes the pass's exit, stops the runner or delays the next
pass. Read afresh at every beat, so a change takes effect at the next one.
Spirality's own heartbeat (`scripts/heartbeat.mjs`), which reads the lane
logs, is separate and unchanged.

- **Kind**: list of text, the program first, at least one; `null` is the same
  as left out
- **Required**: no
- **Default**: none: no beat is run, and the runner logs nothing new
- **Example**: `["npm", "run", "--silent", "heartbeat", "--", "--beat"]`
  (StarCaster's heartbeat command; Spirality has none)

### `server`

The project's own server on the Mini, when it runs one (SP-442). A pull only
replaces files on disk; a server keeps running the code it started with until
it is restarted, so on 2026-11-30 a project's page was two merges behind
after its ticket went Live. With this field, both runners
(`scripts/run_relay.sh` and `scripts/loop_runner.sh`) do for the project's
server what they already do for Spirality's tracker
(`scripts/lib/tracker_restart.sh`): after their pull of the project's
checkout, and after `npm ci` when the package files changed, when HEAD moved
and a path in `watch` changed, they run
`launchctl kickstart -k gui/<uid>/<launchdPrefix>.<job>` and wait up to 20
seconds for any HTTP answer on `port`. Each runner checks what its own pull
moved, so whichever pulls a merge first restarts the server, once it has read
this field (see below). The log gets one line either way:

- `server restarted for <old>..<new>` once the port answers;
- `SERVER RESTART FAILED`, `SERVER RESTART DID NOT COME BACK` or
  `SERVER NOT RESTARTED` (git could not say what moved), each naming the
  range and the exact `launchctl kickstart` command to run by hand. The pass
  carries on; the next pull does not retry a restart that failed.

**After adding or changing this field, restart the project's build, review and
intake lanes once.** `loop_runner.sh` reads the field only when it starts, and
those lanes run for days; the relay starts fresh on every tick and needs
nothing. Until then, a merge one of them pulls first leaves the server on old
code and logs nothing. Do it after the Mini has pulled the merge that carries
the field, and between passes (the runner's only child process is `sleep`), so
no work is cut off:
`launchctl kickstart -k gui/$(id -u)/<launchdPrefix>.loop-build`, then the same
for `loop-review` and `loop-intake`. Found on UB-46, "Restart Upwork Blaster
automatically after each merge" (2026-12-27): its lanes had been running since
Dec 24 and did not know about the field its merge had just added.

A pull that changes only paths outside `watch` restarts nothing and logs
nothing. The pull itself is unchanged: it still runs only into a clean `main`,
so an untracked file in the checkout stops it (the checkout-currency watchdog
names the file) and nothing is restarted until the pull runs.

An object with exactly these three fields:

- `job`: the launchd job's name after `<launchdPrefix>.` (lower-case letters,
  digits and dashes). Never one of Spirality's own jobs: `tracker`,
  `tracker-backup`, `relay` or any `loop-…`.
- `port`: the port the server answers on, on this machine, as a number.
- `watch`: the paths, from the top of the checkout, whose change needs a
  restart: a folder written with its slash (`"server/"`) or a file. At least
  one; none may start with `/` or `:` or climb out with `..`. List the
  package files if the server loads its dependencies.

The server must be a launchd job of the same user, installed by the project
itself; Spirality only restarts it.

A lane can also restart it on request, with no pull: `npm run clickup --
restart-server` (SP-628), for a change no file carries (a key just saved in
Doppler). It restarts only this `job`, takes no name, and exits 0 only when a
new process answers on `port`, printing when it started in Mountain time;
`--dry-run` names the job, port and how long it has run and restarts nothing.
A project with no `server` field gets exit 2 and nothing is done.

- **Kind**: an object `{ "job", "port", "watch" }`, as above; `null` is the
  same as left out
- **Required**: no
- **Default**: none: no server is restarted, and the runners log nothing new
- **Example**: `{"job": "server", "port": 4190, "watch": ["server/", "package.json", "package-lock.json"]}`
  (a project whose launchd job is `<launchdPrefix>.server`; Spirality has
  none: its tracker is `trackerPort`)

### `checkInUrlKey`

The name of the key in the project's Doppler that holds the outside check-in
address (SP-450): a "dead-man's switch" service that texts or emails the
operator when its pings stop. On every relay wake whose Settings page read
back, `scripts/heartbeat.mjs --check` pings that address once, so a machine
that lost power, network or disk, or a stopped tracker, is heard about from
outside it. Only the tracker's home project pings (one machine, one
check-in); every other project's heartbeat prints one line saying so and
reads nothing. This field is the key's **name**, never the address: the
address is a secret and lives only in Doppler. With no such key in Doppler
the heartbeat prints `check-in: not set up (no <key> in Doppler)` and nothing
else changes. [WATCHDOGS.md, "The outside check-in"](WATCHDOGS.md#the-outside-check-in-sp-450)
has the steps that turn it on.

- **Kind**: the name of a key in Doppler: capital letters, digits and
  underscores, starting with a capital
- **Required**: no
- **Default**: `"CHECKIN_URL"`
- **Example**: `"CHECKIN_URL"`

## Old names that still load (SP-130)

Until November 2026 two fields were called `productSlug` and
`productScripts`. A manifest that still uses them loads as if it said
`projectSlug` and `projectScripts`; one that gives a field under both names
with different values is refused, naming both. They are not fields of their
own, and they go away in a later ticket, once every project has moved over:

```diff
-  "productSlug": "normie",
+  "projectSlug": "normie",
-  "productScripts": {},
+  "projectScripts": {},
```

So you can see which projects still need the rename, `npm run doctor` and
the setup wizard's first look (`npm run onboard:look`) each print one warning
line per old name the settings file uses, naming its new name:

```
doctor: warning: spirality.project.json uses the old name "productSlug"; rename it to "projectSlug".
```

A warning changes nothing else: the file loads the same, the doctor's exit
code is the same, and no row of the first look turns BLOCKED.

## Spirality's own manifest

[`spirality.project.json`](../spirality.project.json), at the root of this
repository, is a complete example.
