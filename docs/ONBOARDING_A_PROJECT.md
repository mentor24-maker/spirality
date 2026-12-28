# Onboarding a project onto Spirality: the checklist

Everything a project (Normie, say) needs before its development can run on
Spirality's loops, in one place. Until now the answer was spread across the
project config, the installer, the tracker and Doppler. This page is the
list; planning a real project's setup (SP-89, "Normie is not set up on
Spirality yet: plan its onboarding as tickets") starts from it.

Each item says:

- **What** it is, in plain words.
- **Where** it lives.
- **Who** does it: an agent session, or Dane, and then which of his four
  hand-offs it is (a real secret value, a billing screen, a browser login, or
  a decision only he can make).
- **Check**: the command or screen that shows it is done.
- **Today**: **automated** (a command does it), **manual** (a person or a
  session does it by hand, step by step), or **missing** (nothing does it
  yet, so a ticket has to build it first).

Spirality's own values are given as the worked example throughout.

Worked example: Normie, [docs/onboarding/NORMIE.md](onboarding/NORMIE.md),
every item below walked for one real project, with its tickets.

Looking back: how Normie's setup really went, its hold-ups, and a setup
wizard for the next project, [docs/onboarding/SETUP_REVIEW.md](onboarding/SETUP_REVIEW.md).

A project already on ClickUp: how WaveCenter's move went, where the wizard
stopped and what was left over, [docs/onboarding/WAVECENTER.md](onboarding/WAVECENTER.md).
StarCaster's jobs outside its lanes that touch ClickUp, and the plan for
each before it moves, [docs/onboarding/STARCASTER.md](onboarding/STARCASTER.md).

A project split out of another: how Reel Spinner left StarCaster, the order
its tickets went in, and where it held up,
[docs/onboarding/REEL_SPINNER.md](onboarding/REEL_SPINNER.md).

The first project whose repository, database keys and Vercel project came from
the wizard: how Spiral Pictures' setup went, where it stopped and what the
wizard got wrong,
[docs/onboarding/SPIRAL_PICTURES.md](onboarding/SPIRAL_PICTURES.md).

## The way in: one command

On the Mini, from Spirality's own folder, in a Terminal that is not one of
Spirality's lanes:

```bash
npm run onboard -- --project <slug>
```

(`--product <slug>`, the option's old name, still works.)

A session started by hand also passes Dane's own words that asked for the
project, saved in a file: `--asked-file <file>`. The lanes step puts them,
byte for byte, in the setup ticket's `## Asked` section, and the rerun command
the wizard prints carries the flag, so a rerun has them too. Without it the
ticket says the words were not recorded; they are never invented.

It asks Dane only the answers that are his decisions, once (kept in
`~/loop-logs/onboard/<slug>.answers.json`), then runs every item below in
order: the read-only look, the repo (makes the GitHub repository when
GitHub has none of that name, see section 1), the start (only for an empty repository: its
first commit, see section 1), the clone (the project's `main` into its
checkout folder, only when that folder does not exist yet), the settings file, the sign-ins (**real secret values**: it shows
the commands and asks `Run these now? [y/N]`; on Dane's y it runs them in his
Terminal, on anything else it prints them and stops; the last command makes the
lanes' own Doppler token, below), the database (only when the answers ask for
one: section 7), the hosting (only when the answers ask for a Vercel project:
section 8), the domain (only when the answers name one: section 9), the bus (below), the setup
pull request in the project's repository (its settings file and its `verify`
gate, nothing of the loop's: SP-273), the lanes and the setup ticket, the merge (Dane's merge
phrase on that ticket: **a decision**), protecting `main`, and last the
checkout (below). Each step
checks first whether it is already done, so a rerun after a failed step
picks up there and asks nothing twice. A failed step prints
`FAILED: <step>: <what was seen>` and the rerun command; the step log is
`~/loop-logs/<slug>-onboard.log`. The steps and what changed from the plan:
[SETUP_REVIEW.md, part 3](onboarding/SETUP_REVIEW.md#3-the-wizard-design).

**The cost check (SP-710).** A step may declare a cost check: a function that
says what running it would charge (an amount, how often, who charges, and one
line on how that was worked out), or that it charges nothing and why. Before
such a step does anything, the wizard prints the line. `no charge: <why>` and it
carries on. A charge stops it: in a Terminal it asks `Approve this charge?
[y/N]`, and anything but y stops the run with nothing done. A cost that could
not be worked out stops the same way and is never treated as free (there is no
amount to say yes to, so it always stops). His yes is kept beside the answers,
in `~/loop-logs/onboard/<slug>.cost-approvals.json` (step, amount, how often,
who charges, Mountain time; never a key), so a rerun does not ask again; a
changed amount, schedule or charger asks again. Every step that declares a
check is gated on every run, even one the last run finished, because a finished
step can do its work again (`repo` makes the repository again if it has gone). A
check is handed `{ slug, step }` and itself sees whether the thing it would pay
for is already there, answering `{ free: true, why: 'already there: ...' }`
before it looks up any price; a rerun of a finished setup then prints
`no charge: already there` whatever the price did. An approvals file that is
there but does not parse is a FAILED naming it, never silently replaced. The setup page shows a charge with the
same command minus `--no-prompt`, to paste into a Terminal on the Mini; for an
unknown cost it says there is nothing to approve yet. The step log records the cost
line and his answer. Under `--no-prompt` it never waits: it ends with
`STOPPED: <step>: <the cost line>`, exit 3, and the state file's stop has kind
`cost` with the amount, how often and who charges. The wizard never pays, never
opens a billing screen and never stores a card. The database step (section 7)
the hosting step (section 8) and the domain step (section 9) each declare one.

**Starting it without a Terminal.** The setup page has a Start Setup button,
beside the command to paste, and a delegate sign-in allowed `setup` (Phoebe,
for Dane) may save a new project's answers and start the run through the
tracker (`POST /setup/<slug>/start`; `docs/TRACKER_MVP.md`, "Delegate
sign-ins"). Either runs the wizard in the background with `--no-prompt`, so it
stops at each step that is Dane's and never waits on a Terminal; one run per
slug at a time. It never makes a Doppler write, approves a charge or merges.

With `--no-prompt` (SP-125) it never reads the Terminal, so the tracker's
setup page can drive it: answers still missing, the sign-ins block and a
setup not merged yet each end the run with `STOPPED: <step>: ...` and exit 3
instead of waiting, and the rerun after Dane's move goes on from there.
Either way it keeps `~/loop-logs/onboard/<slug>.state.json` up to date: every
step's outcome (`done`, `skip`, `failed`, `stopped`, `running`, `pending`),
the stop (`kind` `answers`, `paste` with the block's lines in `commands`,
`merge` with the setup ticket's `link`, or `failed`), and `finished`. It holds
commands and links only, never a secret value.

### Before asking Dane for anything, read what is already set up

A setup can be started from the tracker's setup page as well as from the
command, and a repository can be made on GitHub in a minute, so a session
planning a new project may not be the first thing to touch it. Before asking
Dane to make a repository or a queue, or proposing a slug, read what is
there:

```bash
gh repo list <owner> --json name,visibility                 # is the repository there, under what name, public or private
npm run clickup -- queue --list <slug>                      # is there a queue (404: no project of that name)
ssh mac-mini.local 'ls -lt ~/loop-logs/onboard/'            # has a setup been started, and for which slug
```

A `<slug>.state.json` there says which step the setup stands at and, when it
is waiting on Dane, the exact commands (`stop.commands`). Use the names it
holds: a slug and a ticket prefix can never be changed afterwards.

**Why (2026-12-13):** planning Reel Spinner, a session asked Dane to add a
queue under the slug `reelspinner` and offered to make a repository of that
name. He had made the repository as `reel-spinner` minutes earlier and the
setup already stood at its sign-ins step under that slug. He answered that
it was added; nothing of the session's name existed, and the mismatch cost a
round of looking ([onboarding/REEL_SPINNER.md](onboarding/REEL_SPINNER.md)).

### The lanes step names the project's Spirality release

A project with no copy of the loop runs only the Spirality release named for
it ([INTEGRATION.md](INTEGRATION.md)). With none named, its relay's first
pass ends `not run: no Spirality release to run on`, and on Cassidy's setup
(11/17) the lanes step failed for it two steps after the setup could have
said why. So (SP-387):

- **The look** has a `Release:` row: `ready` when a release is named for the
  project, `will do` when none is but one has been cut (the lanes step names
  the newest), and `BLOCKED` when no release has ever been cut, with the
  command that cuts one, `npm run release -- cut`. A BLOCKED row stops the
  setup at the look, before anything is written.
- **The lanes step**, before `onboard:lanes` installs or judges anything,
  reads the record (`npm run clickup -- release list`). A project with a
  release named keeps it (`lanes  <slug> runs Spirality's release-<n>; left
  as it is`). One with none gets the newest named (`release name --project
  <slug> --to release-<n>`), read back with `release list` and written to
  the step log (`| lanes | release | ...`). Naming a new project's first
  release is part of Dane running the setup: it has no lanes on an older
  release yet, so the quiet period that guards moving a running project
  (SP-261) is not at stake. With no release cut at all, the step stops with
  one plain line, `FAILED: lanes: no Spirality release has been cut yet,
  ... Cut one with npm run release -- cut, then rerun`, and nothing is
  installed. Cutting a release stays a separate, deliberate step.
- **A fresh relay pass.** A rerun whose relay's newest pass ended `not run:
  no Spirality release` wakes the relay (`scripts/lib/wakeLane.mjs relay`,
  from the project's checkout) and judges the pass after the wake, never the
  old one. `onboard:lanes` run on its own, with no release named, stops at
  its `release` line with the command that names one.

### The last step: the checkout back on `main`

The lanes step runs the new lanes from the setup branch, `spirality-setup`,
so it leaves the project's checkout on that branch. The merge deletes the
branch on GitHub, and the relay will not pull a checkout that is not on a
clean `main` (every pass would run stale code). So the `checkout` step
(SP-384), after `protect` and before `Done`, fetches, switches the checkout
to `main`, runs `git pull --ff-only`, and reads it back: on `main`, nothing
unsaved, `HEAD` at `origin/main`. Only then does the wizard print
`Done: <slug> is set up`.

- **Unsaved changes in the checkout** stop it with
  `FAILED: checkout: <folder> is on <branch> with unsaved changes (...)`,
  nothing switched, and the state file records the step as `failed`. Save
  them or put them aside, then rerun. A switch or a pull git refuses fails
  the same way, with git's own reason. A checkout on any branch other than
  `main` or `spirality-setup` is not the setup's doing, so it is left as it
  is and the step fails naming the branch.
- **A rerun** on a checkout already on a clean, current `main` says
  `checkout  already done (...)`.
- **The `spirality-setup` branch, on GitHub and in the checkout.** The merge
  is a squash, so git calls the branch "not fully merged", and a pull request
  merged by hand leaves GitHub's copy behind. The step removes GitHub's
  branch (`git push origin --delete`, read back gone) and then the local one
  (`git branch -D`, read back) only on proof: a merged setup pull request on
  `main` was made from that very commit and its merge commit is on
  `origin/main`. Any doubt (a different commit on the branch, a read that
  fails) leaves both and says why, in its output and the step log
  (`| checkout | note | ...`); that is not a failure. A deletion that did not
  happen, read back, is a failure.

### A project with a bus (StarCaster)

One of the questions is whether the project raises its alarms on a bus
(SP-204; what the bus is: [TRACKER_MVP.md, "The bus"](TRACKER_MVP.md#the-bus-starcasters-alarms)).
StarCaster does; WaveCenter and Normie do not, and the default is no. The
answer is `hasBus` in the answers file. On yes:

- the settings file names the project itself as its bus,
  `"busProject": "<slug>"` (SP-356): its Team chat and other noticeboards
  sit in its own queue, and no second tracker project is made. The copy
  puts the file in the project's repository;
- the `bus` step, after the sign-ins, runs `npm run tracker:bus` with
  `TRACKER_DB` set to the tracker's own database. It checks the project is
  there under the operator, saves the `noticeboard` tag on its tag list
  unless it is there (read back), and checks that every loop sign-in of the
  project sees it. A loop sees every project, so there is nothing to grant,
  only that check. The first `bus-post` makes Team chat, in Live, tagged
  `noticeboard`;
- a rerun changes nothing. A project set up before SP-356 whose settings
  still name `"<slug>-bus"` keeps that second project: the step leaves one
  that is there alone, makes one that is missing, and refuses one there
  under another operator, because it may be another project's.

With no bus the step is skipped, and the settings file has no `busProject`.
An answers file written before the question was asked, with every other
answer in it, is not stopped for it: no bus stands. To give a project that
is already set up a bus, put `"busProject"` in its settings file in its own
pull request, and run `npm run tracker:bus -- --config <that file> --name
<project name>` on the Mini with `TRACKER_DB` set.

```bash
echo "the heartbeat stopped at 09:10" | npm run clickup -- bus-post --body-file -   # from the project's folder: posts, read back
```

### The pipeline watchdogs (SP-269)

Every project gets the pipeline watchdogs, so a lane that stops or a ticket
that sticks is said on its bus ([WATCHDOGS.md](WATCHDOGS.md)): the
heartbeat, stale ready, stale answer, throughput, checkout currency and the
failed-pass report. Since SP-273 none of them is copied into the project:
its relay and lane runner are Spirality's, run from Spirality's folder, and
run Spirality's own watchdogs for it (`SPIRALITY_PROJECT` names the
project's checkout). `scripts/onboard/manifest.test.mjs` checks that the
setup copies none of them.

They post to a bus, and a project with none of its own still has its
alarms heard (SP-514): they go to the tracker home project's bus (Spirality's
own Team chat), each post starting with the project's name
(`ALARM: <slug>: ...`, so the alert phone still gets the text). The look says
where: `Bus: where the pipeline watchdogs post: ready (<slug>'s own queue,
...)`, or, with no bus of its own, that they go to Spirality's. Each relay
pass says so in one line of its log (`[relay] <slug> has no bus of its own, so
its alarms go to <home>'s bus`) and runs every watchdog as it does for a
project with a bus. Only when the home project's bus cannot be found either
does the pass say `[relay] FAILED: <slug> has no bus ...`, a failure to fix,
never "expected": the ticket watchdogs then do not run, and the heartbeat,
throughput and checkout-currency checks only report in the log. A watchdog
that fails for any other reason still reads `FAILED`. A project can still
have a bus of its own, as above; `bus-read` (the steward's questions) never
falls back, so a project with no bus reads nothing.

**A project already set up** (Normie, PressPlay) does not get
them from `npm run onboard` again: once its setup is merged, that run skips
the copy step ("the setup is merged"). The copy step run on its own opens
one new pull request in the project's own repository, from Spirality's
folder on the Mini, on a clean `main`:

```bash
npm run onboard:copy -- --answers ~/loop-logs/onboard/<slug>.answers.json --dry-run
npm run onboard:copy -- --answers ~/loop-logs/onboard/<slug>.answers.json \
  --config ~/loop-logs/onboard/<slug>-settings/spirality.project.json --allow-replace
```

The dry run lists every file the pull request holds (the watchdog files
show as `new`) and every file of the project's it would replace: its older
copies of the runners and the loop's other files. Read that list before the
real run; `--allow-replace` is what lets the copy write over them. A
project's own npm command under one of the watchdogs' names (StarCaster's
`heartbeat`) is a conflict the dry run names, and `--allow-replace`
replaces it with the loop's, listed in the pull request. The pull request
is reviewed and merged in that project, on Dane's word, like the first
setup. Running it is that project's step, not this repository's.

**A project's own watchdogs** (a sign-in it depends on, a queue of work
waiting on a person) can show on the tracker's Reporting page: add one
`npm run clickup -- health-report` call to the watchdog, on every pass
([LOOP_CONTRACT.md](LOOP_CONTRACT.md), "A check's health report").

### A project split out of another (Reel Spinner)

A part of one project that becomes a project of its own (Reel Spinner, out
of StarCaster; Dane's decision, 2026-12-13) is set up like any new project:
an empty repository, the command above, its own queue, Doppler project and
lanes. What is different is the order of the work, which crosses two queues:

1. **A list first, in the source project's queue**: one documentation ticket
   that writes down every file, table, setting, job (and the machine it runs
   on) and outside sign-in the part uses, sorted into what moves, what is
   copied and what stays. Every later ticket is written against the merged
   list, never from memory: Reel Spinner's first drafts were wrong in five
   places until they were checked against it.
2. **The move, in the new project's queue**, one ticket per layer, each with
   a `Waits on:` line naming the one before. A ticket copies code across and
   installs, starts and removes nothing, so the part keeps running in the
   source project the whole time.
3. **The switch**, one ticket, done with Dane present and with a way back.
4. **The removal, in the source project's queue**, with a `Waits on:` line
   naming the switch ticket. A `Waits on:` line holds across queues
   ([LOOP_CONTRACT.md](LOOP_CONTRACT.md), "A ticket that waits on another").
   It drops no table without Dane's word.

The new project gets no copy of the source project's ticket code: what the
part used to raise as alarms becomes `applicationChecks` in its manifest
(item 2 below). How Reel Spinner's went, ticket by ticket:
[onboarding/REEL_SPINNER.md](onboarding/REEL_SPINNER.md).

### A project already on ClickUp (StarCaster; WaveCenter did, then left the pipeline)

A project that already runs its own copy of the loop, with its tickets in a
ClickUp Loop Queue, is moved by the same command (SP-159). The wizard tells
it apart by its checkout: the folder is on this Mac, holds its own
`scripts/install_loop_runner.sh`, and has no `spirality.project.json` yet.
Only then does the answers step ask one more question, once:

- **Its Loop Queue list id** (blank: it is not on ClickUp, and the run is
  a new project's). Then **Dane's own ClickUp user id**, so the import files
  his old comments under him, **the old loop's ClickUp machine user id**, so
  the import files the old loop's own comments under the loops rather than
  under a stranger named "ClickUp user <id>" (the old loop's
  `scripts/clickup.mjs` names both), and **any other list to keep a copy
  of** (StarCaster's alarm list).

They go into the answers file as `clickupListId`, `clickupOperatorId`,
`clickupMachineUserId` and `clickupExtraLists`. Under `--no-prompt` (the
setup page's command) the wizard stops at the answers step instead, and the
setup page's answers form asks the same questions: the page sees the same
old loop in the checkout the answers name, and shows the four ClickUp boxes
under Dane's own. Leaving the list id blank there is "not on ClickUp", and
is kept, so the wizard does not stop for it again. Nobody edits the answers
file by hand.

With a list id, five more steps run after the sign-ins and before the copy,
in the order the switch runbook gives
([TRACKER_MVP.md, "Switching a project over"](TRACKER_MVP.md#switching-a-project-over)),
each skipped on a rerun once the step log has it done:

| Step | What it does | Good |
|---|---|---|
| `setup-check` | SP-252: writes the setup branch in the setup folder (`onboard:copy --check-only`: nothing pushed, no pull request), installs the project's packages there (`npm ci`) so its own git hooks run on the commit, and runs the project's own `npm run verify` on it. A red verify first retires the old loop's tests that check the files the setup writes (below), then runs again; still red fails the step **while the old lanes still run**. | `pressplay's own verify passes on spirality-setup, before anything is stopped` |
| `stop` | Reads the old lanes from the project's own installer (`--status`: each lane, its launchd label, its log), runs the snapshot's dry run (below) first, so a missing ClickUp token or list stops the run while the old loop still runs, then reads `--status` again and checks no pass is in flight (a log ending on a `START` with no `END`, unless the lane's `lock:` line says `none` or `STALE`, meaning its runner was killed mid-pass; a loaded lane whose `--status` names no log cannot be checked, and fails the step), and straight after that check runs that installer's `--uninstall`, reading `--status` back. Nothing slow sits between the check and the unload, so a pass that starts during the dry run is seen, not cut off. A project cloned in the same run that turns out to have an old loop stops at `clone`, before the sign-ins, so the rerun (or the setup page's form) asks the ClickUp questions. | `stop  stopped com.wavecenter.loop-build, ...` |
| `snapshot` | `tracker:snapshot`, a dry run (unless the stop step just ran it) then the real one: the Loop Queue list plus every extra list, saved and packed on the Mini. | every count OK |
| `import` | `tracker:import` into the tracker's database, a dry run then the real one. Unlike the others, it runs again on every rerun until `switch-check` has said Safe to switch, because the check's `NOT YET IMPORTED` and `STATUS DIFFERS` both mean "import again" (the import is safe to rerun, and brings an imported ticket ClickUp has changed since up to date). | nothing refused |
| `switch-check` | `tracker:switch-check`. | `Safe to switch.` |

Any of them failing prints `FAILED: <step>: ...` and the rerun command, and
nothing after it runs. A pass in flight is a failure too: nothing is
stopped, and the rerun after the pass ends goes on.

**Switched back to the old loop mid-setup.** If the setup stops after these
five steps (at `copy`, say) and the project's old lanes are put back
(`./scripts/install_loop_runner.sh --install` in its checkout), they write
to ClickUp again, and the import no longer has everything; while they run,
the project's `main` can move too, so the setup branch's verify may no
longer hold. So a rerun before the `lanes` step has begun reads the old
installer's `--status`, and if any lane is loaded again it says so
(`setup-check  <slug>'s old lanes are loaded again ...`, logged as
`stop | again`) and runs all five again, in order: the setup check (its
verify, while the old lanes still run), the snapshot's dry run, the stop, a
fresh snapshot, the import and the switch check. Only what the step log says
after that `again` line counts as done, so a rerun that fails part-way picks
up from there. A rerun whose old lanes stayed stopped skips the five, as
before.

The import run again brings in what the old lanes wrote: new tickets,
comments and replies, and, on a ticket already imported, its status, name,
description, priority, tags, assignee and Loop note, wherever ClickUp
changed it since (its report counts these as `updated`). It never writes
over a ticket someone changed in the tracker; that one is refused by name.
So the switch check after it can say Safe to switch.

Two limits. Once the `lanes` step has begun (any `lanes` line in the step
log, a failed one too), a loaded lane may be Spirality's own:
`onboard:lanes` loads them under the same labels and can fail after that.
So it is no longer read as the old ones coming back; if you put the old
lanes back after that point, stop them yourself before the rerun
(`./scripts/install_loop_runner.sh --uninstall` in the project's checkout)
and run the import and the switch check by hand (`docs/TRACKER_MVP.md`,
"How the loops switch over without a rewrite", steps 4 and 5). And old
lanes turned back on and off again before the rerun are not seen at all,
though they may have written to ClickUp: if that happened, run those two
steps by hand before you go on.

The stop step stops only the lanes the project's own installer names. A
project can have other launchd jobs that read its Loop Queue list
(StarCaster's `pipeline-pulse` and `weekly-report`); they keep running,
and anything they write to ClickUp after the import shows up in
`switch-check` as `NOT YET IMPORTED`, so the rerun imports it. What to do
with such jobs for good is part of that project's own switch (SP-25 for
StarCaster).

The three tracker scripts read their settings from the folder they run in,
and the project's checkout still holds its old loop. So the wizard writes a
**switch settings file**, `~/loop-logs/onboard/<slug>-switch/spirality.project.json`:
the project's new settings file with its ClickUp list, Dane's ClickUp
seat and the old loop's ClickUp machine seat put back, and the tracker home's data folder, and runs the scripts
from Spirality's folder in that folder. Doppler supplies the project's own
keys: its ClickUp token (`CLICKUP_API_TOKEN` must be in the project's
Doppler config) and, after the sign-ins, its tracker seats. The switch
check proves the seats the sign-ins step made for the project: a guest's
lanes named for it (`wavecenter loop-build`) and no operator seat, since
Dane's sign-in belongs to Spirality.

**The old loop's tests (SP-252).** A project that ran its own copy of the
loop has tests of that copy: StarCaster's `scripts/builder/` read its old
loop skills, `docs/LOOP_ENGINEERING.md` and `scripts/loop_runner.sh`, and
fail once the setup replaces them. One rule decides which are retired, never
a hand (`lib/onboardRetire.mjs`): the test file fails when run alone on the
setup branch (`node --test <file>`), passes when run alone on the commit the
branch started from (a scratch worktree beside the setup folder, removed
after), and names a file the setup writes, by path or by file name, itself
or through one file of the repository it names. Each one is deleted in a
commit of its own on the setup branch, and verify runs again. Retiring a
test can break a guard that checks the tests themselves (StarCaster's
`clickupReserveDoor` test looks for tests it then cannot find), so the rule
is applied again to whatever fails next, up to three rounds. The pull request lists every
retired file with the files it names, for review before merging. A test that
fails on main too, or names none of the setup's files, is never retired, so
the verify stays red and the wizard stops before the stop step. The list is
kept beside the setup folder (`<slug>-setup-retired.json`), and a verify that
passed is not run again on the same commit (`<slug>-setup-verified`).

**A test of live code is never retired (SP-254).** A test file is retired
only when everything it tests is the setup's. One that also points at code
the project still runs (a file its npm commands run, or one those load, by
its whole path or a path relative to the test, and that the setup does not
write) is kept, even when the rule above holds: StarCaster's `shipThread`
test read a rewritten `CLAUDE.md` and also tested `npm run ship`'s script.
The run says so on a `not retired:` line naming that code and the tests in
the file that fail, and stops while the old lanes still run. Fix those tests
by hand in the setup folder (on `spirality-setup`), commit there, and rerun:
the pull request lists each one under "Tests kept, fixed by hand", with what
failed. The list is kept beside the setup folder
(`<slug>-setup-hand-fix.json`).

The copy step then always runs with `--allow-replace`, and its pull
request lists every file of the project's it replaces (since SP-273 only
the made files: `CLAUDE.md`, `package.json`, `.gitignore`, the settings
file), and every other file in the folders it writes into, which it does
not touch (nothing is deleted; the list is for the reviewer, not a to-do
list). The old copy itself (`loop/`, its `scripts/`, its `.claude/` skills
and hooks) stays where it is until the project's own queue removes it
(move 6 in [INTEGRATION.md](INTEGRATION.md)); the setup adds no npm
command, so the old copy's `clickup` and `doctor` are left as they were
(the project's own `verify` is always kept). The lanes step installs the new
lanes with Spirality's installer (`--project <checkout>`), under the same
launchd labels the old ones had; the old lanes are already stopped by then,
and the installer refuses, naming them, if any is still installed.

The checklist below stays as what the wizard does, item by item, and how
to check each one by hand.

## The gaps, at a glance

The items below marked **missing**, gathered here so they can become tickets:

1. **The loop was copied into the project.** Closed for a new project by
   SP-273. Dane chose the copy on 2026-11-08, planning SP-23 and SP-25:
   *"a wizard copy now is fine for now,"* and on 2026-11-12 decided loop
   code lives only in Spirality, its lanes run against the project from
   Spirality's own folder, and nothing is copied in
   ([INTEGRATION.md](INTEGRATION.md), SP-261). The setup now writes only
   the project's settings file and `verify` gate (with the `.gitignore` line
   and `CLAUDE.md` sections its lanes need), and installs its lanes with
   Spirality's installer. PressPlay's lanes run on release-4 since
   2026-12-13 (SP-584); no PressPlay lane runs its own copy any more.
   WaveCenter is not part of this: Dane decided on WC-278 that it stays
   separate, so SP-575's move of its lanes onto release-4 is being undone
   (WC-357; [INTEGRATION.md](INTEGRATION.md)).
   StarCaster's lanes were named onto release-4 on 2026-12-13 (SP-589).
   Normie and PressPlay still carry the copy they were given
   (`scripts/`, `lib/`, `loop/`, `.claude/`) in their repositories; removing
   it is a ticket in each one's own queue (move 6). StarCaster removed its
   copy on 2026-11-26 (StarCaster #1109, "Delete StarCaster's copy of the
   loop once its lanes run from Spirality"). Checked on each repository's
   `origin/main` on 2026-11-29; check again the same way before relying on
   this list (DOCTRINE 6.26).
2. **Some of the copied code still said "spirality".** Both halves are
   fixed. SP-96 fixed the Doppler half: the npm scripts run `doppler run`
   through `scripts/with_doppler.mjs`, and `npm run doctor` checks, all with
   the `dopplerProject` and `dopplerConfig` the config names (item 3). SP-97
   fixed the runner: `scripts/loop_runner.sh` wrote `~/loop-logs/spirality-...`
   and printed a `com.spirality.<skill>` restart line whatever the config
   said; it now reads `logDir`, `projectSlug` and `launchdPrefix` from the
   config, like `scripts/install_loop_runner.sh` and `scripts/run_relay.sh`.
3. **Loop sign-ins were per lane, not per project.** Fixed by SP-95: a
   project that does not run the tracker gets machine sign-ins named for
   itself (`normie loop-build`), so its `create` can no longer re-issue
   Spirality's (item 4).
4. **The tracker project's GitHub repository field could disagree
   unnoticed.** Fixed by SP-99: SP-80 added the field, and the loops still
   read the repository from the project config's `githubRepo`, but
   `npm run doctor` now compares the two (item 4).

## 1. The GitHub repository

- **What.** The project's code, as `owner/name` (Normie:
  `mentor24-maker/normie`). Pull requests go there, and its `main` must never
  change unchecked (`CLAUDE.md`, engineering rule 1).
- **Where.** On GitHub. Inside it, the CI workflow
  `.github/workflows/ci.yml`, which runs `npm ci` then `npm run verify` on
  every pull request and every push to `main`; and a `verify` script in the
  project's `package.json` (Spirality's: syntax check, secret check, tests).
- **Who.** An agent session: copying the workflow, writing `verify`, and
  protecting `main` with `gh api` (the required check is `verify`; force
  pushes and deletions off). Making the repository itself, when it does not
  exist, is the wizard's `repo` step; Dane's part is the answers: the
  repository's name (`githubRepo`) and its visibility (`repoVisibility`,
  `private` or `public`, blank is `private`).
- **The `repo` step** (SP-709), after the look and before `start`. When
  GitHub has no repository of the `githubRepo` name, it runs `gh repo create
  <owner/name> --private` (or `--public`, as answered), with no files, and
  reads it back with `gh repo view` (the name and the visibility must match
  the answers). A repository that is already there is only read, never
  written to, and its visibility, name, files and settings are left alone:
  the step says `already done (<owner/name> is there)`. A refused create or
  a read-back that does not match prints `FAILED: repo: <what was seen>` and
  the rerun command, and nothing after it runs. The look says `will do`, not
  BLOCKED, for a missing repository, naming the visibility; it stays BLOCKED
  when the owner in `githubRepo` is not this Mac's `gh` sign-in or one of its
  organisations. Making a repository is free on GitHub, public or private;
  the paid plan that locks `main` on a private repository stays a note.
- **An empty repository** (SP-154). A repository made on GitHub with no
  files has no `main` branch yet. The look says so as `will do`, not
  BLOCKED: protecting `main` (unless GitHub's plan refuses it, below), the
  Node version and the check all wait for the first commit. The wizard's `start` step, right after the look, makes
  that commit and pushes it to `main`: the minimum the setup runs on, from
  `scripts/onboard/templates/starter/` (a `package.json` whose
  `npm run verify` runs the tests, with `engines.node` from the answers'
  `nodeVersion`, or this Mac's major Node version when that is empty; its
  `package-lock.json` for CI's `npm ci`; `.nvmrc`; a `.gitignore` covering
  `node_modules/`, `.env` and `.env.*`; a README naming the project; and one
  placeholder test). It chooses no framework or stack. It pushes without
  force and reads the result back from GitHub (`gh repo view --json
  isEmpty,defaultBranchRef` shows `main`, not empty, and `main` is the one
  commit pushed); a refused push or a read-back that does not match fails
  the step and nothing after it runs. A repository with any commit is never
  written to: the step says `already done (... already has a main branch)`.
  The starter answers to `npm run verify` only, so the look blocks an empty
  repository whose answers set another `checkCommand`.
- **A `package.json` with no `package-lock.json`.** On any project, empty
  or not, the look blocks a `main` that has a `package.json` but no
  `package-lock.json`, on its own row (`GitHub: package-lock.json on
  main`), because the `verify.yml` the setup copies runs `npm ci` with
  `cache: npm`, and both refuse without one (Upwork Blaster's first setup
  pull request failed CI that way). The fix it names: in a checkout of
  `main`, run `npm install --package-lock-only`, commit the
  `package-lock.json` it makes, push it, and run the setup again.
- **A private repository on GitHub Free** (SP-382, Cassidy). GitHub will
  not protect a branch on a private repository on the Free plan: it answers
  `403 Upgrade to GitHub Pro or make this repository public to enable this
  feature.` The setup treats that as a known outcome, not a stop. The look
  shows the `GitHub: protecting main` row as `noted`, not BLOCKED; on an
  empty repository it asks GitHub's rulesets (`gh api
  repos/<owner>/<name>/rulesets`), which answer with no branch, so the
  refusal shows before anything is set up, not at the last step. The
  `protect` step finishes with the note `main NOT locked: ...` in its output,
  the step log and the state file, so the setup ends `finished` and its
  closing lines say `main` is not locked. It never says "main protected".
  - **Why it is still safe.** The relay's merge gate
    (`lib/mergeOnComment.js`) refuses a pull request with no checks, or with
    a check that is not green, so the loop still merges only work whose
    `verify` passed. GitHub's lock is a second guard, not the only one. What
    goes unchecked is a direct push to `main`, which no loop makes.
  - **Getting the lock later.** Make the repository public (a decision), or
    move the account to GitHub Pro, about $4 a month (a billing screen).
    Then run the setup again: the note never counts as done, so the rerun
    tries the `protect` step again, protects `main` and reads it back.
  - **The next limit.** A private repository on Free gets 2,000 GitHub
    Actions minutes a month, and every pull request's and every merge's
    `verify` spends them (for scale, Spirality used about 330 minutes in one
    day of runs). Past that, CI stops until the month turns or the plan
    changes.
  - Any other answer still fails the step as before: another 403, a 404
    other than "not protected", a refused PUT, or a read-back missing a rule.
- **Check.**
  - `gh api repos/<owner>/<name>/branches/main/protection` shows
    `"contexts":["verify"]` and `"allow_force_pushes":{"enabled":false}`.
  - A test pull request shows a `verify` check that runs and goes green.
- **Today.** **Manual.** Spirality's own protection was set by hand; no
  script sets it for a new repository.

## 2. The project config file

- **What.** One JSON file of the project's ids, names, paths and phrases.
  Every substrate module reads it instead of a literal, so the same code
  serves every project.
- **Where.** At the root of the project's repository. The file is always
  named `spirality.project.json`, in every project (it is
  `CONFIG_FILE` in `lib/projectConfig.mjs`; there is no `<project>.project.json`
  name). `lib/projectConfig.mjs` finds it by walking up from the current
  folder and checks every key; `scripts/project_config.mjs` prints one value
  for the shell scripts. A missing required key, an unknown key or a
  malformed value stops the caller with a message naming the key.
- **Who.** An agent session writes it. Two values are Dane's decisions: the
  merge phrases and whether any lane may merge without him
  (`autoMergeLanes`).
- **Check.** From the project's repository:
  `node scripts/project_config.mjs githubRepo` prints the repository, and
  exits non-zero naming the key if anything in the file is wrong.
- **Today.** **Manual** (written by hand; the checking is automated).

The fields, what each is for, whether it is required, its default and an
example, and the format's version (`"manifestVersion": 2`, the first line of
every manifest), are written once, in
[PROJECT_MANIFEST.md](PROJECT_MANIFEST.md). A manifest without the version,
or written to another one, is refused before any lane runs. The old names
`productSlug` and `productScripts` still load for now; the same document
says how to move off them.

A project with health checks of its own (is the site importing, are its
keys good, are its links whole) lists them in the manifest as
`applicationChecks`: each a name, a shell command and how often, in minutes.
Each command exits 0 when all is well and non-zero printing one line saying
what is wrong, and posts nothing itself. Spirality runs them from its own
checkout (`npm run app-checks -- --config <the project's
spirality.project.json>`; each command runs in the project's folder) and
posts what changed to the project's bus, so the list needs `busProject` and
`"tracker": "api"` too. The shape and the
post rules are in [PROJECT_MANIFEST.md](PROJECT_MANIFEST.md) and
[INTEGRATION.md](INTEGRATION.md), "3. Application checks".

## 3. The Doppler project and its keys

- **What.** Doppler holds every secret the loops use; the repository holds
  only their names (it is public). Each project has its own Doppler project,
  named in `dopplerProject`, with the config named in `dopplerConfig`.
- **A free place.** A Doppler workplace holds only so many projects. The
  look (`npm run onboard:look`) counts the projects Doppler lists against a
  limit kept in a setting, `DOPPLER_PROJECT_LIMIT`, a plain whole number stored
  in the Spirality Doppler project (never written in this repository).
  When the project is absent and the list is at the limit, the row is BLOCKED
  before anything is made: remove an unused Doppler project, or raise the
  limit (a billing screen, Dane's call). Without the setting the row says the
  look could not tell, and blocks nothing.
- **Where.** In Doppler. The list of names a project expects is
  `EXPECTED_SECRETS` in `scripts/lib/expectedSecrets.mjs`:

  | Key | What it is for |
  |---|---|
  | `TRACKER_TOKEN_LOOP_BUILD` | the build loop's tracker sign-in |
  | `TRACKER_TOKEN_LOOP_REVIEW` | the review loop's tracker sign-in |
  | `TRACKER_TOKEN_LOOP_INTAKE` | the intake loop's tracker sign-in |
  | `TRACKER_TOKEN_RELAY` | the relay's tracker sign-in |
  | `TRACKER_TOKEN_HAND_RUN` | a session started by hand |
  | `TRACKER_TOKEN_APP` | the project's live website, for its bug reports and alarms (the operator pastes it into the website's host) |
  | `TRACKER_TOKEN_OPERATOR` | Dane's own sign-in, for the page |
  | `RESEND_API_KEY` | the key the tracker sends the hand-over email with |
  | `TRACKER_NOTIFY_TO` | Dane's address for that email |
  | `CLICKUP_API_TOKEN` | the ClickUp token; only needed while a project is still on ClickUp, or to import its ClickUp history (`tracker/import.mjs`) |

  A project that runs a lane of its own adds one more key per lane: see
  item 4, "A lane of the project's own".

  **Where the operator's own sign-in lives (SP-465).** `TRACKER_TOKEN_OPERATOR`
  is not kept in `dopplerConfig`, the config the lanes read: a lane that
  could read it could post as the operator. The project that runs the
  tracker names a config of its own for it, `dopplerOperatorConfig`
  (Spirality's is `dev_operator`, a branch config of `dev`), and its lanes
  reach Doppler with a service token that reads `dopplerConfig` alone, kept
  outside the repository in the file `dopplerLaneTokenFile` names
  (`~/.config/spirality/spirality-lanes.doppler-token` on the Mini).
  `scripts/loop_runner.sh` hands it to every pass as `DOPPLER_TOKEN`.
  `bash scripts/move_operator_token.sh`, run once by the operator on the
  lanes' machine, makes the config and the token, moves the sign-in and
  reads every step back; its last line is
  `TRACKER_TOKEN_OPERATOR: only in dev_operator`. `npm run tracker:signins`,
  `npm run tracker:test-text` and `npm run doctor` look for it there. Until
  the script has run, the config does not exist yet and the two tools read
  the sign-in from `dopplerConfig` instead, each saying so in a line
  starting `warning:`; doctor marks a copy still in `dopplerConfig`
  `MUST GO`. A project without these two fields keeps every key in
  `dopplerConfig`, as before (docs/PROJECT_MANIFEST.md).

  **A new project starts scoped (SP-611).** The settings file the wizard
  writes names `dopplerLaneTokenFile`
  (`~/.config/spirality/<projectSlug>-lanes.doppler-token`), and the sign-ins
  block ends with `bash scripts/scope_project_lanes.sh --setting-up <the settings folder>`,
  the same command as below, for this one project (`--setting-up` skips its
  check of the project's old runner, which a project being set up still has
  loaded until the `stop` step replaces it): it makes a service token
  that reads the project's `dopplerConfig` only, writes it to that file
  (owner-only) and reads back that it cannot read Spirality's own Doppler. No
  value is printed or typed. A rerun skips the step when the file holds a
  token, and makes only the token when the sign-ins already answer but the
  file is missing. The project's first lane pass then logs that it reaches
  Doppler with the lanes' own service token.

  **Gap: another project's lanes are not scoped until its manifest names a
  token file.** (Projects set up before SP-611.) A project whose manifest names no `dopplerLaneTokenFile`
  runs its lanes on the Mini's own Doppler login, which can read
  `spirality/dev_operator`. Every such pass says so in its log, in a line
  starting `LANE DOPPLER NOT SCOPED: this project's config names no
  dopplerLaneTokenFile`. Closing it takes two parts (SP-608): Dane runs
  `bash scripts/scope_project_lanes.sh` once on the Mini, which makes a
  service token for each project's own `dopplerConfig` only, writes it to
  `~/.config/spirality/<projectSlug>-lanes.doppler-token` (owner-only) and
  reads back that it cannot read Spirality's own Doppler; then each project
  merges one manifest line, `"dopplerLaneTokenFile"`, naming that file, as a
  pull request in its own repository. A project whose commands name another
  Doppler config (`--config prd`) is left out and named by the script,
  because a lane token reads one config; `--include <projectSlug>` takes it
  anyway. Until a project's manifest line merges, the lane hook (SP-446),
  which refuses `doppler secrets get` and the operator's secret name in a
  lane's commands, is what stands between its lanes and the sign-in.

  The email keys and `TRACKER_TOKEN_OPERATOR` belong with the project that
  runs the tracker server (they are marked `trackerHome`); a project using
  Spirality's tracker does not need them, and its doctor does not ask for
  them. `CLICKUP_API_TOKEN` is marked `clickup`: doctor asks for it only
  from a project that still talks to ClickUp, its `tracker` `"clickup"` or
  its `loopQueueListId` a real list (Spirality's is, the record kept to
  compare against). A project never on ClickUp (`tracker` `"api"`, ClickUp
  ids `"0"`, like Normie) needs no ClickUp key. The tracker also reads `TRACKER_NOTIFY_FROM` if it is there
  (optional, `tracker/notify.mjs`), and `TRACKER_URL` / `TRACKER_API_URL` can
  override the config (item 2). A runner never holds a token: it sets
  `TRACKER_TOKEN_NAME` to the secret's name, and the door reads the value
  inside its own `doppler run`.
- **Who.** Making the Doppler project is **Dane: a billing screen / browser
  login** (the Doppler dashboard). Putting values in is Dane's too (**a real
  secret value**): sessions are refused Doppler writes, so a session hands
  Dane a command for his Terminal, or he uses Doppler's own page (DOCTRINE
  4.1 has the command and the order of its steps). The tracker tokens are the exception: `npm run
  tracker:signins -- create` writes them itself, run by Dane on the Mini.
- **Check.** `npm run doctor` says which Doppler project and config it
  looked in (`Doppler project normie, config dev`), then prints every name
  that project needs as `present` or `MISSING`, names only, never values.
- **Today.** Making the project and putting values in: **manual**. The
  check: **automated** for any project (SP-96). Every npm script that needs
  keys runs through `scripts/with_doppler.mjs`, which reads `dopplerProject`
  and `dopplerConfig` from the config, so a copy reads its own project's
  keys with no edit.

## 4. The tracker project and its sign-ins

- **What.** The project's queue in the tracker on the Mini
  (`http://mac-mini.local:4180`): a project with its own slug and ticket
  prefix (Normie: `NO-1`, `NO-2`, ...), its GitHub repository, and one
  sign-in per loop lane.
- **Where.** In the tracker's database on the Mini (`trackerDataDir` of the
  project that runs it, Spirality's `~/spirality-tracker`). The project's
  slug is the config's `projectSlug`, its prefix `trackerPrefix`. The
  sign-ins are the seats in `TRACKER_SEATS` (`scripts/lib/expectedSecrets.mjs`).
- **How a second project's loops sign in** (decided on SP-95: each project
  its own). Every project's loops share the one tracker, but never an
  actor, because `create` gives a found actor a new token and that stops
  the old one.
  - The project that runs the tracker (its config sets `trackerPort`;
    Spirality) keeps the bare lane names (`loop-build`, `loop-review`,
    `loop-intake`, `relay`, `hand-run`) and holds the operator's own
    sign-in, `TRACKER_TOKEN_OPERATOR`, in its `dopplerOperatorConfig`
    (item 3) when it names one.
  - Any other project (no `trackerPort`; Normie) gets one machine actor per
    lane named for itself and the lane (`normie loop-build`, ...), each
    token kept under the same secret names (`TRACKER_TOKEN_LOOP_BUILD`, ...)
    in **its own** Doppler project. It has no operator seat: its project's
    operator is Dane's existing actor, found by name, and never given a new
    token.
  - `create` and `check` refuse unless `doppler run` is for the config's own
    `dopplerProject`, so one project's run never reads or writes another's
    secrets. And once the tracker holds another project's tracker project,
    `create` gives a new token to an actor under a bare lane name (or to
    the operator) only when this run's Doppler project holds the
    operator's own working sign-in, which only the project that runs the
    tracker has. Otherwise it is a second project whose config wrongly sets
    `trackerPort`, about to take over the first project's sign-ins, and it
    is refused, whether or not that project's tracker project already exists (made
    by `create` or on the page). A guest's own seats, named for it, are
    never refused: a rerun after a lost token just re-keys them.
- **A lane of the project's own** (SP-180). A project that runs a lane
  beside the built-in ones (WaveCenter's `loop-handoff`) names it in its
  `spirality.project.json`:

  ```json
  "projectLanes": ["loop-handoff"]
  ```

  That one line gives the lane a machine seat, like the built-in ones
  (`loop-handoff` for the project that runs the tracker,
  `wavecenter loop-handoff` for any other), its token kept as
  `TRACKER_TOKEN_LOOP_HANDOFF` in the project's own Doppler project. Then:
  1. `npm run doctor` lists `TRACKER_TOKEN_LOOP_HANDOFF` as `MISSING`.
  2. A session runs `tracker:signins -- create` on the Mini again, from
     Spirality's folder (it needs no secret typed, so it is not Dane's to
     run). For a project other than Spirality, name its database and its
     settings file:
     `TRACKER_DB=~/spirality-tracker/tracker.db npm run tracker:signins -- create --name <slug> --config ~/WebApps/<slug>/spirality.project.json`.
     It makes the new actor, proves its token at the tracker and writes it
     into Doppler, read back, and leaves every other seat alone.
  3. `npm run doctor` shows it `present`; `tracker:signins -- check` (same
     `TRACKER_DB` and `--config`) names it.
  4. Only then install the lane: the project's own
     `./scripts/install_loop_runner.sh`, run in its main checkout on the
     Mini once the pull request that lists the lane has merged, then
     `--status` shows the lane `loaded:   yes`. A merge alone loads
     nothing: WaveCenter's WC-163, "Install the hand-off lane so
     member-ticked tasks reach the queue again", went Live on 2026-11-09
     with steps 2 and 4 undone, and its lane stayed off until 9:30 AM MT
     the next day.
     Until the config names it, the door refuses every pass of that lane:
     `TRACKER_TOKEN_NAME must name a loop's own tracker secret (...), not
     "TRACKER_TOKEN_LOOP_HANDOFF". A lane of this project's own signs in
     only once its name is in the project config's "projectLanes".`
  5. Send the lane's name to the tracker, so it gets its own pause switch
     on the project's Settings page (SP-401). From Spirality's folder,
     with `SPIRALITY_PROJECT` naming the project's checkout:
     `SPIRALITY_PROJECT=~/WebApps/<slug> npm run clickup -- project-lanes`.
     It prints one line per lane,
     `paused.loop-handoff=off`, read back from the tracker; `settings`
     lists the same line from then on. Run it again whenever
     `projectLanes` changes.

  A lane name is lower-case words joined by single dashes, listed once, and
  never a built-in seat's name (`operator`, `loop-build`, `loop-review`,
  `loop-intake`, `relay`, `hand-run`) nor `name`, whose secret would be
  `TRACKER_TOKEN_NAME`, the variable every runner sets to say which secret
  to read. Anything else stops the config from loading, naming the entry,
  so a bad entry never reaches the built-in lanes' sign-ins.
- **Who.**
  - The project: `npm run tracker:signins -- create --name <project name>`
    makes it if it does not exist, or Dane makes it with the tracker page's
    Create Project form (**a browser login**).
  - The GitHub repository field (SP-80): `tracker:signins create` fills it
    from the config's `githubRepo` (SP-107), so the project's Edit page is
    no longer needed for it. A new project is made with it; an existing
    project with the field empty has it filled in; one that records a
    different repository is left alone, both are printed, and the command
    fails, for Dane to say which is right. Each write is read back. The
    tracker's website still lets only a person change a project.
  - The sign-ins: Dane runs `tracker:signins create` on the Mini, which
    makes each actor, gives it a token, proves it at the tracker and writes
    it into Doppler. For a project that does not run the tracker, with
    `TRACKER_DB` set to the tracker's database (Spirality's
    `~/spirality-tracker/tracker.db`), after Spirality's own. It runs from
    any folder given the project's settings file, `--config <path to
    spirality.project.json>`: the command and its Doppler wrapper both read
    that file, so its sign-ins land in that project's Doppler project, and
    no copy of the file in the current folder (the `/tmp` workaround on
    SP-98) is needed.
- **Check.**
  - `npm run tracker:signins -- check` asks the tracker who each seat's
    token is; every line must name its own seat.
  - The Projects screen at `trackerUrl/projects` lists the project with its
    prefix and repository.
  - `npm run doctor` (or `npm run clickup -- repo-check` alone) reads the
    project's repository field with the loop's own sign-in and compares it
    with `githubRepo`: the same is fine, an empty field is reported with the
    Edit form's address to fill it in, and a different one fails with both
    named. It only reads; `tracker:signins create` is what writes the field.
  - `npm run clickup -- queue` from the project's repository lists its
    tickets (empty at first) with no error.
- **Today.** The project and every project's sign-ins: **automated**
  (`tracker:signins create`), each project with its own (above). The
  repository field: **automated** (`tracker:signins create`, SP-107); its
  agreement with `githubRepo`: **automated** (`npm run doctor`, SP-99). The
  `tracker:signins` npm script runs under the config's own Doppler project
  (SP-96), so in another project's checkout it reads and writes that
  project's secrets, never Spirality's.

## 5. The loop lanes on the Mini

- **What.** The jobs that make the loops run without anyone at the keyboard:
  `loop-build`, `loop-review` and `loop-intake` (each a kept-alive runner
  starting a fresh Claude session every 30 minutes) and the relay (one pass
  every 10 minutes: merges on Dane's word, `MAIN MOVED` notes). Each is a
  launchd job (the Mac's own service manager: it starts a job at login,
  restarts it if it stops, and survives a reboot).
- **Where.** `~/Library/LaunchAgents/<launchdPrefix>.<job>.plist` on the
  Mini, made by Spirality's `scripts/install_loop_runner.sh --project
  <checkout>` (the setup's lanes step runs it, SP-273). The runners are
  Spirality's `scripts/loop_runner.sh` and `scripts/run_relay.sh`, started
  in the project's main checkout. Logs are `<logDir>/<projectSlug>-<job>.log`. The
  labels and the log folder come from the config, so Normie's jobs
  (`com.normie.loop-build`, say) can sit beside Spirality's.
- **Who.** An agent session on the Mini, from the project's main checkout on
  a clean `main`. Signing Claude in on the Mini (`claude login`), if it is
  not, is Dane's (**a browser login**).
- **Check.** In Spirality's folder,
  `./scripts/install_loop_runner.sh --status --project <checkout>` shows
  every job `loaded: yes`, and after the first pass each log has a `START`
  line. (A project still on its own copy: the same command without
  `--project`, in its checkout.)
- **Today.** **Automated** (the installer). Since SP-97 the runners name
  every log, lock and restart label from the config too, so a second
  project's runners keep to their own files (`normie-loop-build.log`,
  `normie-sync.lock`). Never rerun the full installer from a loop session:
  it reloads the lane that session runs in.
- **Run from Spirality's folder (SP-271; the setup's way since SP-273).** The installer in
  Spirality's own folder now takes the project's checkout:
  `./scripts/install_loop_runner.sh --status --project ~/WebApps/<project>`
  lists that project's jobs and, on each one's `runs:` line, whether it runs
  Spirality's runner or the project's own copy, and in which folder. With
  `--install --project <checkout>` it writes the project's jobs under its own
  `launchdPrefix`, starting Spirality's `scripts/loop_runner.sh` (or
  `run_relay.sh`) in the project's checkout, with `SPIRALITY_PROJECT` naming
  it; each pass pulls the project's main and never Spirality's. It refuses
  to replace jobs that still run the project's own copy unless
  `--take-over` is given too, because that is switching the project over, a
  step Dane approves. A manifest with `"ownLanes"` (docs/PROJECT_MANIFEST.md)
  is refused even with `--take-over`. `--print-plists --project <checkout>` shows the files
  it would write, and writes nothing. The tracker and its backup are never
  installed for a project.
- **Moving a project's lanes to new names (SP-510).** When a project's
  manifest changes its `launchdPrefix` or `laneName` (a renamed project), its
  jobs and its `<logDir>/<old lane name>-*` files still carry the old names.
  One installer step carries them across, run from Spirality's folder:
  `./scripts/install_loop_runner.sh --project <checkout> --rename-from <old
  launchdPrefix> --rename-from-name <old lane name>`. Put the new names in
  the project's `spirality.project.json` first: it reads them from there and
  never from the command. A manifest with no `laneName` names its lanes by
  its `projectSlug`, so the old lane name is the old slug. Add `--dry-run`
  first: it lists every job it would stop and every file it would move, and
  changes nothing.
  - **Which jobs it stops.** The jobs under the old prefix. When only the
    lane name changes and the prefix stays (the jobs already run under the
    new prefix and only the files carry the old name), the jobs under that
    prefix are the ones writing the old-named files, so they are waited for,
    stopped before any file moves, and started again by the install. Example
    for that case: `--rename-from <the prefix in the manifest>
    --rename-from-name <old lane name>`.
  - **Order, with the project's own folder move:** stop on the old names,
    move the folder, rename, start on the new names. The rename itself waits
    (up to `--rename-wait` seconds, 1800 unless given) until no old lane is
    in the middle of a pass: a runner asleep between passes does not hold it
    up, a lane working or a relay pass running does. Past the limit it
    changes nothing, names the busy lane and exits non-zero. Everything the
    install would refuse for (a lane running the project's own copy of the
    loop without `--take-over`, a worktree checkout, a missing tool) is
    checked first, so a refusal leaves the old lanes running. It checks
    again that a lane is between passes right before it stops each job. A
    pass counts as running whether it holds the old-named or the new-named
    lock (a runner reads the manifest fresh), and old jobs that run the
    project's own copy of the loop are refused without `--take-over`. The
    old files are listed again after the jobs stop, so ones made during the
    wait move too. A new lane name that starts with `<old lane name>-` is
    refused.
    Then it stops and removes the old jobs, moves each old file to the new name (appending
    to a file that already has the new name, never overwriting it), and
    installs and starts the new jobs the normal way. Every step is read back;
    a failed one says which and exits non-zero. If the project's checkout
    moves, run it from the new place (`--project` names where the lanes will
    work).
  - **Dane approves it.** A session never runs it on the Mini's real jobs.

## 6. The skills, hooks and rules in the project's repository

- **What.** What a Claude session in the project's repository reads and is
  held to: the four loop skills, the hook that stops edits on `main`, and the
  rules file.
- **Where.** The skills, the hooks and the door stay in Spirality's
  folder. A lane's pass is handed Spirality's `plugin/` folder (the skills,
  and the no-edits-on-main and door hooks, SP-272), and its
  `npm run clickup` reaches Spirality's door. In the project's repository
  there is only:
  - `CLAUDE.md` (the rules for every session, including "How to work with
    Dane" and where the project's tickets live), with the setup's sections
    appended once.
  - `spirality.project.json`, and the `verify` script in `package.json`
    (the project's own, or its check command when it has none).
- **Who.** The setup writes them. What the rules say about the project
  (what it is, who its users are) is Dane's decision.
- **Check.** `scripts/dry_project_pass.sh` in Spirality's folder: a pass
  for a project with no `.claude/` folder finds its skill and is refused an
  edit on `main`.
- **Today.** **Automated** for a new project (SP-273): nothing of the loop
  is copied in, so a fix reaches every project without a re-copy. A project
  set up before then still carries its copy until its own queue removes it
  (gap 1; WaveCenter is separate and keeps its own, WC-278); until then Spirality's relay clears that project's finished
  worktrees every hour (SP-500), a manifest with
  `ownLanes` included (SP-807), and puts an `ALARM:` on the bus when a
  project's clean-up has gone a day unfinished. The project's `CLAUDE.md` and doctrine stay
  in the project: they are its rules for agents.

## 7. The project's Supabase database

- **What.** A Supabase project for the new project's data, made in one of
  Dane's Supabase organizations, with its address and keys stored in the
  project's own Doppler config. Only for a project whose answers say
  `needsDatabase` (yes or no; blank is no). With yes the step asks, once, for
  `supabaseOrg` (slug, id or name), `supabaseRegion` (as Supabase names it,
  such as `us-west-1`) and `supabaseFreeLimit` (how many running projects the
  free plan allows one person). None has a default: each is his decision, and
  none is typed into the code. Optional: `supabaseProjectName` (default the
  slug) and `supabaseMonthlyCost` (a new paid project's monthly price in
  dollars, more than 0, which lets a charge be approved; without it, or with 0,
  a charge is an unknown cost and always stops).
- **Where.** The wizard's `database` step, after the sign-ins
  (`scripts/onboard/onboard.mjs`), using `lib/onboardSupabase.mjs`. It reads
  and makes the project through Supabase's management address
  (`https://api.supabase.com`) with an access token kept in the tracker home's
  Doppler config as `SUPABASE_ACCESS_TOKEN`. It stores `SUPABASE_URL`,
  `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY` (Supabase's new
  `sb_publishable_...` and `sb_secret_...` keys, read with `reveal=true` so
  the values come back) and (only when it made the project)
  `SUPABASE_DB_PASSWORD` in the project's `dopplerProject` and `dopplerConfig`.
  Only when a project has no new pair does it fall back to the legacy
  `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`, which Supabase retires
  in early 2027; the done line says which kind was stored. The address and the
  password are stored the moment the project exists, before the wait and the
  key read, so a later failure cannot lose the password. The values go in
  through one file made for the upload and removed straight after; none is
  ever an argument, a log line, a printed line or part of the state file.
  The access token needs the permissions "API Keys: Read" and "API Key
  Secrets: Read" to read the key values; a 403 on that read stops with those
  words.
- **Who.** Making the access token is **Dane's, a browser login**: when it is
  missing the step stops (kind `paste`, the page in the stop's `link`) naming
  <https://supabase.com/dashboard/account/tokens> and the Doppler name to save
  it under; nothing is made. The rest is the wizard's, on his one y: it asks
  `Run these now, here, in this Terminal? [y/N]`, and under `--no-prompt` or
  without a Terminal it stops with the rerun command, having made nothing.
- **The free slots.** The step counts every running project in every
  organization on the free plan the token can see; paused projects do not
  count. A plan it cannot read for any organization makes the cost unknown,
  which always stops. The free limit and the organization are his answers.
- **Check.** The cost check runs before anything is made, on every run: a
  project of that name already in the organization is `no charge: already
  there`; the organization on the free plan with a slot left is `no charge`;
  a paid plan, no free slot, or a plan Supabase would not name stops for his
  word (`kind` `cost`), never making anything. After making it the step waits
  until Supabase says `ACTIVE_HEALTHY`, reads the keys, stores them and reads
  each back from Doppler. A refusal or a half-made project prints
  `FAILED: database: <what was seen>` (the password and token are taken out of
  Supabase's words first); the rerun finds the project that was made by its
  name and carries on, never making a second. A project found paused is a
  `FAILED` that says so (unpause it in Supabase's dashboard; the step never
  changes a project). A project found with its address and keys already in
  Doppler is `already done`. One the step finds
  with no keys stored gets them stored, but not the database password, which
  Supabase only lets the maker see: reset it in Supabase's dashboard if it is
  needed. `npm run onboard:look` has a `Database:` row from the answers alone;
  it never calls Supabase.
- **Today.** **Automated** once the token is saved (Dane's browser step). No
  tables, data or sign-in settings are made inside the new database, and the
  step never pauses, changes or removes a Supabase project or a plan. The
  first real run is Spiral Pictures'.

## 8. The project's Vercel project

- **What.** A Vercel project for the new project's site, connected to its
  GitHub repository, with its settings copied from its own Doppler config.
  Only for a project whose answers say `needsVercel` (yes or no; blank is no).
  With yes the step asks, once, for `vercelTeam` (slug, id or name). It has no
  default: it is Dane's decision, and none is typed into the code. Optional:
  `vercelProjectName` (default the slug), `vercelMonthlyCost` (see the check
  below) and `vercelSettings` (the names to copy; default the database's
  address and keys when section 7 made one, never its password, else none).
  A blank `hosting` answer is filled in as Vercel.
- **Where.** The wizard's `hosting` step, after the database
  (`scripts/onboard/onboard.mjs`), using `lib/onboardVercel.mjs`. It goes
  through Vercel's management address (`https://api.vercel.com`) with an access
  token kept in the tracker home's Doppler config as `VERCEL_TOKEN`. The
  project, its repository and its settings are made in one call, so a refusal
  leaves nothing half made. Settings are stored as Vercel's write-only kind and
  for the live site only: a preview is built from a pull request nobody has
  merged yet, so it is not handed the live database's keys.
- **Who.** Two steps are **Dane's, a browser login** each, and the step stops
  (kind `paste`, the page in the stop's `link`) having made nothing: making the
  access token, at <https://vercel.com/account/settings/tokens>; and letting
  Vercel see the repository, at <https://github.com/apps/vercel>, when its
  GitHub app was given only some repositories. The rest is the wizard's.
- **Check.** The cost check runs before anything is made, on every run. A
  project already connected to the repository, or a team on the free Hobby
  plan, is `no charge`. On a paid plan a project has no price of its own, but
  its usage is billed once the team's monthly credit is spent, so the step
  never calls it free: it stops for Dane's word (`kind` `cost`) on
  `vercelMonthlyCost`, the most he expects the site to add in a month, and with
  none written it always stops. That figure is his estimate, not a limit Vercel
  keeps to; Vercel's own spend settings are where a limit is set. A plan Vercel
  would not name stops too. Hobby does not deploy a private repository an
  organization owns, so that is refused up front. After making the project the
  step reads the project, its repository and its setting names back (Vercel
  never gives a write-only value back, so values are not compared). A refusal
  prints `FAILED: hosting: <what was seen>`, with the token taken out of
  Vercel's words, and all of them left out when they repeat a setting; a rerun finds a project by the repository it is
  connected to and never makes a second. One already there is `already done`
  and is never changed: when its live site lacks a setting, the step stops and
  names it. `npm run onboard:look` has a `Hosting:` row from the answers alone;
  it never calls Vercel.
- **Today.** **Automated** once the token is saved. No server, build or
  `vercel.json` is written into the project's repository (its own queue chooses
  its stack), no domain is set, and no plan is ever changed.

## 9. The project's domain

- **What.** The project's web address, attached to its Vercel project, with
  the exact DNS records to set printed and checked. Only for a project whose
  answers name a `domain` (a plain name he already owns, such as
  `example.com` or `photos.example.com`: no `https://`, path, port, wildcard
  or trailing dot, which the answers check refuses by name) and say
  `needsVercel`. Blank, the default, means none, added later: the step is
  skipped, and so is a domain with no Vercel project to attach it to.
- **Where.** The wizard's `domain` step, after `hosting`
  (`scripts/onboard/onboard.mjs`), using `lib/onboardVercel.mjs` and the same
  Vercel access token as section 8. It finds the project by its repository,
  lists the project's domains, attaches the domain if it is not there, and
  reads the list back. It then asks Vercel what the domain's DNS must hold
  and looks the domain up in DNS (`deps.resolveDns`; tests hand it a
  stand-in).
- **Who.** **Buying a domain is Dane's, a billing screen**: the wizard never
  buys, renews or transfers one. **Setting the records is Dane's, a browser
  login** at the registrar: the wizard never changes a record there (it has
  no registrar it can reach), it names them and checks them.
- **Check.** The cost check runs first, on every run. A domain already on the
  project, or one attached on a team whose plan Vercel names, is `no charge`
  (Vercel charges nothing to attach a domain you own); a plan Vercel will not
  name is an unknown cost and always stops for his word. Then: the domain
  attached and resolving to Vercel (any of Vercel's addresses, or its CNAME
  target) and verified is `done` (`already done` on a rerun). Otherwise the
  step prints the records (an apex name takes an A record, any other name a
  CNAME, and a domain Vercel has not verified also its TXT proof) and stops
  with kind `domain`, the records as the stop's `commands`, exit 3; in a
  Terminal it prints them and the rerun command the same way. Records can
  take a while to spread, so the rerun after he has set them says `done`. A
  domain already on another Vercel project is a `FAILED` naming that project;
  nothing is moved or removed. `npm run onboard:look` has a `Domain:` row from
  the answers alone; it calls neither Vercel nor DNS.
- **Today.** **Automated** up to the records: attaching, reading back and
  checking are the wizard's; buying the domain and setting its records at the
  registrar are Dane's. No mail records, no redirects between domains.

## 10. Your Steps: the list of what is Dane's

- **What.** A list on the tracker's setup page (`/setup/<slug>`), under the
  heading "Your Steps" and above the full step list: every step that needs
  his own touch, in the order the wizard reaches them. Each row has a Title
  Case name, which of his four hand-offs it is (a real secret value, a
  billing screen, a browser login or a decision), one line on what to do, a
  link that opens the exact page in a new tab (or the commands to copy, with
  a Copy button), and where it stands: done, waiting on him now, or not
  reached yet.
- **Where.** The wizard writes the list into the state file as `yourSteps`
  (`yourSteps` in `scripts/onboard/onboard.mjs`) and refreshes it once the
  answers are read and at every stop, which fills in the link or commands
  only the stop knows (the setup ticket's page, the domain's records).
  `tracker/setup.mjs` (`yourStepsOf`) works out each row's standing and
  `tracker/web/render-projects.mjs` (`renderYourSteps`) draws it.
- **What it lists.** The answers, the sign-ins, the Supabase token and cost
  approval, the Vercel token, repository access and cost approval, the
  domain's cost approval and records, and the merge of the setup pull
  request. Rows follow the order the wizard reaches them: at the database
  and hosting steps the cost approval comes before the keys rerun and the
  live site's settings. A step the project does not need (no database, no Vercel
  project, no domain) is left out. It also lists the stops that come
  between: the rerun in a Terminal that saves the database's keys, the live
  site's missing settings on Vercel, and answers still missing at the
  database or hosting step (written in the answers file, because the form
  closes once the sign-ins are made). Every stop the wizard raises for him
  marks exactly one row (`waitingIndex`); an answers stop at a step with no
  answers row of its own marks the first row.
- **Never.** No secret value is in a row or on the page, and the page never
  runs the setup. A state file written before the list shows no section.
