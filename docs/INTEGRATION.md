# How Spirality and a project meet

Spirality is the development pipeline: the tracker, the loops that build,
review and merge, the bus, and the watchdogs. A **project** is an application
the pipeline builds: StarCaster, Normie, PressPlay, and Spirality itself.
WaveCenter is not one (below): it is a separate project that uses the tracker
through its API only. This document says where one ends and the other begins.

## The decision

Dane decided this on SP-261, "Spirality and its projects meet in nine
unwritten places: write down the four integration points, and move the loop
code out of the projects" (2026-11-12):

> My impression from reading the list of places they touch today is that is
> was mostly Spirality functionality being written into Starcaster codebase,
> which again, was just because that's where we started from. So to the
> extent that's the case, I think the solution is placing it strictly in
> Spirality's code base and abstracting it to work with all projects.

The pipeline was first built inside StarCaster's repository, on ClickUp,
before it had a name. Most of what still connects the two is pipeline code
living in the wrong repository. So the rule is:

**Pipeline code lives only in Spirality and works for every project. A
project provides four things, listed below, and nothing else. Spirality reads
nothing about a project except through those four, and a project never calls
the tracker, the bus or the loop's own code.**

This replaces two earlier answers: "projects pin a version of a shared
package" (`docs/PLAN.md`, phase 5) and "a project gets the loop as a wizard
copy" (Dane, 2026-11-08: *"a wizard copy now is fine for now"*). Both
put loop code inside the project. A new project gets no copy since SP-273;
the projects set up before then keep theirs until move 6 below.

## What a project provides

### 1. A manifest

`spirality.project.json` at the root of the project's repository: who the
project is. Its GitHub repository, Doppler project and config, tracker
prefix, merge phrases, protected files (`governancePaths`), auto-merge
lanes, and the application checks below.

- **Spirality owns the format.** It is written down once, with a version
  number, in [PROJECT_MANIFEST.md](PROJECT_MANIFEST.md) (SP-262). A
  manifest with a missing field, an unknown field or the wrong version is
  refused, with the field named, before any lane runs.
- **Nothing about the machine goes in it.** Which machine runs the tracker,
  and its address, are Spirality's to know, not the project's.

### 2. A gate

`npm run verify` in the project's repository. Exit 0 means the project's own
checks pass; anything else means they do not. Spirality runs it before a pull
request opens, in review, and before the setup wizard stops anything, and
never looks inside it. What it runs (typecheck, tests, doctrine checks) is
the project's business.

### 3. Application checks (optional)

Checks that watch the **application**, not the pipeline. StarCaster's
are the site import watch, unapplied database changes, AI keys, broken links
and its workers. Each is listed in the manifest with a name, the command to
run and how often. Each command:

- exits 0 when all is well, and non-zero when something needs attention,
  printing one line saying what;
- posts nothing and calls nothing of Spirality's.

**Spirality runs them** on its own schedule and posts what they find to that
project's bus, as an alarm (texted to Dane) or a plain post, by the same
rules as every other bus post. The check's code stays in the project because
only the project knows what "healthy" means for it.

**The field** is `applicationChecks` (`docs/PROJECT_MANIFEST.md`, manifest
version 2). Each entry:

```json
{ "name": "site-import-watch", "command": "node scripts/site_import_watch.mjs",
  "everyMinutes": 10, "alarm": true, "timeoutSeconds": 60 }
```

`name` (a slug, unique), `command` (one shell string, run from the folder
holding the manifest) and `everyMinutes` (10 or more) are required; `alarm`
defaults to `true` and `timeoutSeconds` to 60 (at most 300). A wrong entry is
refused when the manifest loads, naming the entry and the field, and a list
with checks in it needs `busProject` and `"tracker": "api"` (the bus is a
tracker project).

**The runner** is `npm run app-checks` (`scripts/app_checks.mjs`, decisions
in `lib/appChecks.js`). It runs the checks that are due, without the
tracker's sign-in in their environment, and posts through `bus-post`, read
back. `--dry-run` prints what it would post and writes nothing.

**When it runs:** on every relay pass, every 10 minutes (SP-274,
`scripts/run_relay.sh` with `scripts/lib/relay_app_checks.sh`), after the
relay's own pass and signed in as the relay; each check's `everyMinutes`
still decides whether it actually runs. When the manifest lists a check,
the relay's 480 seconds are shared: the check step gets at most 180 of them
(`RELAY_APP_CHECKS_LIMIT_SECONDS`, at least 1) and the relay part the rest,
so a check that hangs is stopped and said so in the log, and can never hold
up a merge. A check whose own `timeoutSeconds` is longer than that share is
cut short at it. A project that lists no checks keeps all 480 seconds for
the relay part, starts nothing, and logs `app-checks: none listed`. A
checkout whose `package.json` cannot be read is a failed step, never "none
listed". A check pass that fails makes the relay's END
line read `A STEP FAILED AND SAID SO ABOVE`, never `pass complete`; the relay
part's merges and hand-backs in that pass stand. `scripts/install_loop_runner.sh
--status` shows the newest `app-checks:` line from the relay log.

**The post rules**, by what the check said last time and this time:

| Before | Now | Posts |
|---|---|---|
| well (or never run) | failing | `<name>: <its one line>`, with `ALARM: ` in front when `alarm` is true |
| failing | failing | nothing, except once a day: `<name>: still failing since <time, MT>: <line>` (an alarm check's reminder is an alarm too) |
| failing | well | `<name>: well again`, never an alarm |
| well | well | nothing |

Only the first line a check prints is posted (cut at 300 characters), and
the value of any variable whose name looks like a key or token is replaced
by `[hidden]`. A command that exits non-zero printing nothing is posted as
`exited <code> with no message`; one past its time limit is stopped and
posted as `did not finish in <n> seconds`. What each check said last is kept
in `<logDir>/<projectSlug>-app-checks.json`, saved only once its post
landed, so a post that did not land is tried again on the next pass, and
the pass exits 1 naming it.

### 4. Its rules for agents

The project's `CLAUDE.md` and its doctrine (`docs/DOCTRINE.md` and the
like): what the application is, who its users are, how its pages must look.
Spirality's lanes read and follow them. What they say is Dane's decision for
each project.

## What Spirality owns

Everything else, written once and working for every project from the
manifest:

- **The tracker** and the door into it (`npm run clickup`), including the
  tracker sign-ins each project's lanes use.
- **The lanes**: intake, build, review and the relay (merge on Dane's word,
  hand-back, conflict tickets), and the launchd jobs that run them, one set
  per project. They run from Spirality's own folder and work in a git
  worktree of the project's repository.
- **The skills and hooks** a lane's Claude session works under. Spirality
  supplies them to each session instead of copying them into the project's
  `.claude/` folder.
- **Auto-merge** (Lanes A and B), turned on per project by the manifest
  (StarCaster runs both, Spirality Lane A only).
- **The bus**: one per project, the Team chat ticket, alarms texted to Dane,
  the "New on the Bus" count, and Dane's switch words
  (`docs/TRACKER_MVP.md`, "The bus").
- **The pipeline watchdogs**: heartbeat, throughput, stale ready, stale
  answer, repair and reconcile, report failure, the pulse and the weekly
  report's counting. They run for every project, not only StarCaster
  (SP-260).
- **Pacing and pauses**, scoped to one project: a usage limit or a pause in
  one project's lanes never stands down another's.
- **The setup wizard**, which reads the manifest, makes the tracker project,
  its sign-ins and its bus, checks the gate, and installs the lanes.

## Where Spirality and StarCaster touch today

Checked on the Mini on 2026-11-12, the day StarCaster moved to the tracker
(SP-25), and where each ends up:

| # | Today | Whose it is | Ends up |
|---|---|---|---|
| 1 | `spirality.project.json` in StarCaster's repository | The boundary | Stays, as the manifest, once its format is published and checked. |
| 2 | A copy of Spirality's door, runner and libraries in StarCaster's `loop/` folder, with no record of which Spirality version it came from | Spirality's | Leaves StarCaster. The lanes run from Spirality's folder. |
| 3 | StarCaster's `scripts/lib/clickup.cjs` posts alarms to the tracker itself, with the machine name `mac-mini` written into StarCaster's code (PR #1004, SC-791) | Spirality's | Deleted. Spirality posts what application checks find. |
| 4 | The bus, Team chat (SCBUS-1) | Spirality's | Spirality's alone. Only Spirality and Dane write to it. |
| 5 | StarCaster's gate: the list of checks the wizard saved as its check command | The boundary | Stays, under the one name `npm run verify`. |
| 6 | launchd jobs named `com.starcaster.*`, logs in `~/loop-logs`, and StarCaster's old usage-limit stand-down file there (`loops.standdown`, read only by StarCaster's code) | Spirality's | Installed and owned by Spirality, one set per project, with pauses scoped to one project. |
| 7 | GitHub: pull requests, branch protection, merge phrases | The boundary | Stays. The project's repository is where Spirality works. |
| 8 | StarCaster's tracker sign-ins (actors 31 to 35); StarCaster's own app keys in its Doppler project | Sign-ins: Spirality's. App keys: StarCaster's | Unchanged. |
| 9 | `scripts/run_bus_relay.sh` runs pipeline watchdogs and application checks side by side | Mixed | Pipeline watchdogs move to Spirality. Application checks stay in StarCaster as commands listed in its manifest. |

The loop skills and hooks the wizard copied into StarCaster's `.claude/`
folder are Spirality's too, and leave with item 2.

## How a change reaches the projects: staged rollout

Once the loop code lives only in Spirality, one Spirality change could reach
every project at once. The original plan stopped that by letting each project
pin a package version. Dane chose to keep the safeguard another way (SP-261,
2026-11-12, answer "A"):

- **Spirality runs its own lanes on a new release first.** Spirality is the
  first project to meet every change.
- **Each project runs a release Spirality names for it.** A project moves to
  the new release after a quiet period on Spirality's own lanes, or on Dane's
  word.
- **A bad release is rolled back for one project** by naming its previous
  release again, without touching the others.

### What a release is, and the commands (SP-265)

A **release** is one commit of Spirality's `main`, named by a git tag
`release-1`, `release-2` and so on, counting up. Which release each project
runs is written down in the tracker (next to its pipeline controls), never in
a committed file: every release ever named for a project, newest first, with
who named it and when. The newest is the one it runs. Spirality's own project
has no release: its lanes always run `main`, so they meet every change first.

| What | Command | Refused (exit 2) when |
| --- | --- | --- |
| Cut a release | `npm run release -- cut` | `main` has not moved since the last release |
| See them | `npm run clickup -- release list` | (read-only; exit 1 if the tags cannot be read) |
| Name one for a project | `npm run clickup -- release name --project <slug> --to release-<n>` | the tag does not exist, or it is Spirality's own project |
| Roll a project back | `npm run clickup -- release back --project <slug>` | it has no earlier release to go back to |

`cut` reads `main` and the tags from GitHub itself, pushes the new tag and
reads it back. It changes no branch. `name` and `back` read the tracker's
record back after the write, and exit 1 when it did not stick. A roll-back
names the newest earlier release numbered lower than the one running now, so
rolling back twice goes two steps back, never back up to the bad one.

The Settings page shows each project's release in its **Spirality Release**
group (SP-275): the release it runs, when and who named it, and the one
before it. Its operator gets **Move to Newest** (names the newest release,
read from the tags at the moment of the click) and **Roll Back** (the same
roll-back as `release back`). Both go through the same store call as the
commands, and the page reads the record back before it says it saved.
Spirality's own project shows that it always runs the newest release, with
no buttons.

### How a project's lanes run on their release (SP-276)

It now works this way. The runners (`scripts/loop_runner.sh` and
`scripts/run_relay.sh`) stay in Spirality's main checkout. For a project other
than Spirality, at the start of every pass they read the release the tracker
names for it (`release list`) and run the pass from that release's own copy
of Spirality: the door, the plugin's skills and hooks, and the pause, work,
wake and model checks all come from there. Spirality's own lanes keep pulling
and running `main`.

- **One copy per release in use**, in Spirality's log folder:
  `<logDir>/releases/release-<n>`, made with `git worktree add --detach` at
  the release's tag, then `npm ci`. It is used only once it is whole (a ready
  mark names its commit). `scripts/lib/releaseCheckout.mjs` keeps them, under
  Spirality's sync lock so a fetch never meets a pull.
- **A newly named release** (a move or a roll-back) takes effect at the start
  of that project's next pass. A pass already running is never stopped.
- **No release named:** the pass does not run, and its log says so in one
  line. Never a silent run on `main`.
- **The named release cannot be made ready** (the tag is missing, the fetch
  fails, `npm ci` fails, the record cannot be read): the pass runs on the
  release that project ran last, logs why, and posts one line to the project's
  bus (once, not every pass). With no release run before, it does not run,
  and the bus line is an ALARM.
- **Tidying:** at the end of a pass, a copy that no project names, no project
  ran last, no live pass is on, and that is not the newest release is removed.
- `scripts/install_loop_runner.sh --status` shows the release each project's
  lanes run on, and the copies on this machine.

### Moving to the newest release by itself (SP-277)

Each project other than Spirality's own has a pipeline control on the
Settings page, **Quiet Days Before Moving** (`release.quiet-days`, 0 to 30).
At **0**, the default, nothing moves by itself: a project moves only when a
release is named for it by hand. Above 0, every relay pass of Spirality's own
project moves it to the newest release once all of these hold:

- the newest release is newer than the one the project runs (a project with
  no release named yet is left alone: its first release is named by hand);
- the project was never rolled back from that release (a release some later
  entry replaced with a lower one waits for a person to name it again);
- that release has run on Spirality's own lanes for at least that many days,
  counted from when its commit reached `main` (Spirality's lanes always run
  `main`, so that is when they began running it; a release tag records no
  time of its own);
- there has been no `ALARM:` post on Spirality's own bus (`busProject` in
  Spirality's `spirality.project.json`) since then.

The move is the same record write as `release name`, read back, and the
project's bus (its own queue's Team chat, as the setup wizard makes it
since SP-356, or an older `<slug>-bus` project) hears one
plain line naming the old and new release and how to roll back. When
Spirality's bus, or the release's time, cannot be read, nobody can tell
whether the release was quiet: nothing moves, and the relay pass lists
it among the steps that failed. The relay prints one `release-follow` line per project with quiet days
above 0, saying what it did, or why not.
Spirality's own project has no such control: the Settings page leaves it out
and the tracker refuses it, because its lanes always run `main`.

All four slices are done.

## The moves

Each is its own ticket in Spirality's queue, and each removal from a project
is a ticket in that project's own queue, filed once Spirality's side is Live:

1. Publish the manifest's format, with a version, and refuse a manifest that
   does not match it.
2. Run a project's lanes, door, skills and hooks from Spirality's folder,
   with pacing and pauses scoped to one project.
   Slice 1 done (SP-263): every lane file in the log folder is named for its
   project, checked by `scripts/lib/laneFiles.test.mjs`.
   Pause done (SP-237): `scripts/loop_runner.sh` and `scripts/run_relay.sh`
   ask `scripts/pause_check.sh` before every pass, and any non-zero exit
   counts as paused. It runs `npm run clickup -- pause-check`, which applies
   `settingsPauseVerdict` (`lib/pipelinePause.js`) to the Settings page's
   switches, read from the tracker for this one project
   (`/pipeline-controls/<project>`), so the pause is scoped to one project.
   Gap: it does not use `projectPauseVerdict`, the older lookup in
   `lib/pipelinePause.js` that finds a project's pause-switch ticket. No
   lane, runner or script calls it; only its test,
   `scripts/lib/laneFiles.test.mjs`, does. Removing it, or deciding to keep
   it, is its own ticket.
   Slice 2 done (SP-270): with `SPIRALITY_PROJECT` set to a project's
   checkout folder, the door (`npm run clickup`), `scripts/project_config.mjs`
   and `scripts/with_doppler.mjs`, run from Spirality's folder, read that
   project's manifest and Doppler project, and the door does its git work in
   that checkout. Unset, they read the manifest found from the current folder
   up, as before. The runners set it in slice 3.
   Slice 3 done (SP-271): `scripts/install_loop_runner.sh --project
   <checkout>` installs a project's four lanes under its own prefix, each
   starting Spirality's runner in the project's checkout with
   `SPIRALITY_PROJECT` set; `scripts/loop_runner.sh` and
   `scripts/run_relay.sh` then pull that checkout's main (never Spirality's),
   start each pass there, and run Spirality's door and application checks
   for it. No project is switched over yet: replacing or removing a
   project's own-copy jobs needs `--take-over`, with Dane's word.
   Open before a switch-over: a project's lanes run Spirality's scripts and
   `node_modules` from Spirality's folder without taking Spirality's sync
   lock, so Spirality's own lanes pulling main and running `npm ci` can
   change those files under a project's pass mid-call.
   Slice 4 done (SP-272): a project's pass is handed Spirality's plugin
   folder (`plugin/`) with Claude Code's standard `--plugin-dir` option and
   asks for its skill as `/spirality:<skill>`. The folder's skills are
   `.claude/skills` through a link, so there is one copy; its hooks run from
   Spirality's folder: the no-edits-on-main hook, and
   `scripts/hooks/door_from_spirality.cjs`, which refuses a bare
   `npm run clickup` in the pass and names the corrected command
   (`npm --prefix "<spirality>" run clickup`) to send again, plus a
   session-start note saying the same up front (SP-725: the hook first
   rewrote the command, which auto mode's safety check could not review).
   So the skills' door lines work in a project with no door of its own at the
   cost of one refused call. The plugin
   name is used because a project's own copy of a skill under the bare name
   (StarCaster's, until move 6) would win over Spirality's. Spirality's own
   passes are started exactly as before. `scripts/dry_project_pass.sh` shows
   it working for a project with no `.claude/` folder.
   Slice 5 done (SP-273): the setup wizard copies none of the loop into a
   new project. Its setup pull request holds the project's settings file
   and `verify` gate, plus the `.gitignore` line and `CLAUDE.md` sections
   its lanes need (`scripts/onboard/manifest.json`), and its lanes step
   installs the lanes with Spirality's own installer, `--project
   <checkout>`, and files the setup ticket through Spirality's door.
   `scripts/dry_onboard_lanes.sh` shows the lanes step for a project with no
   loop code. Projects set up before then keep their copy until move 6.
3. Let a project list application checks in its manifest for Spirality to run
   and post to its bus.
   Done: SP-264 added the `applicationChecks` field and
   `npm run app-checks`; SP-274 runs it on every relay pass.
4. Move the pipeline watchdogs into Spirality for every project (SP-260,
   filed 2026-11-12, which also sorts StarCaster's watchdogs into pipeline
   watchdogs and application checks).
   Slice done (SP-266): the heartbeat watchdog (`scripts/heartbeat.mjs`)
   runs in Spirality and says on the bus when a lane stops running.
   The rest of SP-260's watchdogs are still to move.
5. Name a Spirality release for each project, Spirality's own lanes first.
   Slice 1 done (SP-265): releases, the tracker's record of which one each
   project runs, and the commands to cut, name and roll back (above).
   Slice 2 (SP-275): the Settings page's Spirality Release group.
   Slice 3 (SP-276): each project's lanes run on the release named for it.
   Slice 4 done (SP-277): Quiet Days Before Moving, a project moving to the
   newest release by itself after a quiet period (above).
   WaveCenter's lanes were moved onto release-4 on 2026-12-11 (SP-575),
   against Dane's decision in WC-278 (below); WC-357, in WaveCenter's queue,
   moves them back. PressPlay's lanes moved onto release-4 on 2026-12-13
   (SP-584), so none of them runs its copy.
   StarCaster was named onto release-4 on 2026-12-13 (SP-589).
   On 2026-12-22 (SP-694) Alphire UX, Cassidy, Normie, PressPlay, StarCaster and
   Upwork Blaster were named onto release-5 (Reel Spinner already ran it),
   because release-4 lacked the usage cutoff (ff10417), and their lane
   runners were restarted.
   On 2026-12-24, after SP-742, those six and Reel Spinner were named onto
   release-6. No runner needed a restart: `scripts/loop_runner.sh` had not
   changed since release-5.
6. In each project's queue: remove the copied loop (`loop/`, the copied
   `.claude/` skills and hooks) and, in StarCaster, the tracker posting in
   `scripts/lib/clickup.cjs` and the watchdogs in `run_bus_relay.sh`.

## WaveCenter is separate

WaveCenter is outside move 6 and every other move onto Spirality's code. Dane
decided this on WC-278 (2026-11-28), in these words: "WaveCenter and Spirality
stay clearly separate: Spirality is Alphire's [project], WaveCenter is the DEO.
WaveCenter gets its own door, written for WaveCenter and talking to the
tracker only through its API, not a copy of Spirality's code." (One word is
bracketed because `npm run check:wording` bans the one Dane wrote there
outside the work log; his exact sentence is in WC-278 and in this ticket's
work log entry.) SP-575
moved its lanes onto release-4 against that decision; SP-636 and WC-357
undo it. Nothing here plans a move of WaveCenter onto Spirality's code.

## Bringing a new application in

When the moves are done, a new application joins the pipeline by:

1. writing its `spirality.project.json`;
2. making `npm run verify` its gate;
3. listing any application checks;
4. running the setup wizard.

Nothing is copied into its repository.
