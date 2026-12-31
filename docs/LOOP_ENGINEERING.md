# Loop Engineering on Spirality

How Spirality is built: a **spec → build → review** loop, pointed at
Spirality's own queue in **the tracker**, the ticket system that runs on the
Mini (`http://mac-mini.local:4180`, ids like `SP-12`). Which tracker, which
project and which ids come from the project's manifest,
`spirality.project.json`, never from the code. Dane specs work in plain
language; agent sessions build it into pull requests and independently review
them; Dane merges. Nothing reaches `main` without a passing CI check and his
word.

The lanes run as launchd jobs on the Mini: the intake, build and review loops,
and alongside them the bus relay, the heartbeat that says when a lane has gone
quiet, and the watchdogs moved across from StarCaster
([`docs/WATCHDOGS.md`](WATCHDOGS.md) says which ones, and how to run each by
hand). Where a rule here was learned on StarCaster, its guide
(`~/WebApps/starcaster/docs/LOOP_ENGINEERING.md`) has the incident.

History: this file was first copied from WaveCenter's on 2026-10-11, when the
loop still ran on a ClickUp list. The ClickUp lists are kept read-only as the
record of what came before; nothing reads from or writes to them
([`docs/TRACKER_MVP.md`](TRACKER_MVP.md)).

## The three steps

| Step | Skill | Who runs it | What it does |
|---|---|---|---|
| 1 | `loop-spec` | a session, with Dane | interviews him, files small tasks with acceptance criteria and test steps |
| 1 | `loop-intake` | a loop | takes the oldest request he filed from the tracker page (`Requested`), writes it up in `loop-spec`'s shape with his words kept verbatim, slices it if it is more than one PR, and hands each ticket to him (`Needs your input`); his "go" queues it |
| 2 | `loop-build` | a loop | claims the next task, builds it in its own worktree, passes `npm run verify`, opens a PR, hands it to review |
| 3 | `loop-review` | a loop | independently re-verifies the PR, then hands it to Dane (`Ready to launch`) or back to build (`Rework`) |

The skills live in `.claude/skills/`; Claude Code discovers them nowhere else.

## Tracker access — one door, set by the manifest

Every ticket touch goes through **`npm run clickup -- <command>`**
(`scripts/clickup.mjs`, wrapped in Doppler by `package.json`, so each sign-in
is supplied without any agent or human handling it). The name stayed from the
ClickUp days; the door talks to whichever tracker `spirality.project.json`
names. Never the claude.ai connector.

The manifest fields the door reads:

| Field | What it says | Spirality's value |
|---|---|---|
| `tracker` | which kind of tracker the door talks to | `"api"` (the tracker on the Mini) |
| `trackerUrl` | the tracker's page, the address in a ticket link | `http://mac-mini.local:4180` |
| `trackerApiUrl` | the address the loop itself calls | `http://127.0.0.1:4180` |
| `trackerPrefix` | the letters before a ticket's number | `SP` |
| `dopplerProject` / `dopplerConfig` | where the sign-ins are kept | `spirality` / `dev` |

Every field, for every project, is in
[`docs/PROJECT_MANIFEST.md`](PROJECT_MANIFEST.md). Work for another project
goes in that project's own queue (StarCaster's tickets are `SC-`, WaveCenter's
`WC-`), never here.

**Who is signed in.** Each loop signs in to the tracker as its own machine
actor (`loop-build`, `loop-review`, `relay`, ...), and a session started by
hand signs in as `hand-run`, never as Dane. So who wrote a comment is read off
its author, not guessed from its text: every reader that asks "did Dane speak
last?" reads the comment's author ([`docs/LOOP_CONTRACT.md`](LOOP_CONTRACT.md),
"Who is talking"). Comments written on ClickUp ended with a `[machine]` marker
line, because there the token acted as Dane's own seat; the readers still
strip that marker from those old comments, and nothing writes it any more.

**A restarting tracker (SP-885).** When the tracker refuses a connection
(it is restarting, so nothing is listening yet), the door waits about a second
and sends the same request again, for up to 20 seconds in total across the
whole command (`TRACKER_REFUSED_WAIT_MS` sets it; 0 never retries). Only a
*refused* connection is retried: it never reached the server, so a write
cannot post twice. A reset or a timeout may have been acted on and is never
retried. Any answer from the tracker refills the 20 seconds, a tracker that
stays down is still reported as a failure (HTTP 0, `ECONNREFUSED`, how long it
kept trying), and one line on the error stream says when the waiting began and
when the tracker answered again.

The everyday commands (`npm run clickup` bare prints the full list):

```bash
npm run clickup -- whoami                                       # proves the token works; says who it acts as
npm run clickup -- queue --claimable                            # first line = the task loop-build should claim
npm run clickup -- queue --status "In review"                   # first line = the task loop-review should take
npm run clickup -- get --task <id>                              # header + body, recorded PR, send-back count
npm run clickup -- comments --task <id>                         # the comments, oldest first, Mountain time
npm run clickup -- waiting [--task <id>]                        # is this ACTUALLY waiting on Dane? exit 0 no / 3 yes
npm run clickup -- task --name "..." --status Queued --priority high --tags epic --body-file -   # file a ticket
npm run clickup -- claim --task <id>                            # loop-build's atomic claim
npm run clickup -- status --task <id> --status "In review"      # a machine-status move; assignees auto-cleared
npm run clickup -- ask --task <id> --status "Needs your input" --body-file -   # hand it to Dane: card + status + assignment
npm run clickup -- pr-opened --task <id> --pr <pr-url>          # record the PR (required; verifies both directions)
npm run clickup -- verdict --task <id> --pass --commit <sha>|--fail --if-status "In review" --body-file -   # the review verdict; a PASS names the commit reviewed
npm run clickup -- describe --task <id> --body-file -           # REPLACE the description (left column)
npm run clickup -- comment --task <id> --body-file -            # a plain note
npm run clickup -- tag --task <id> --add wont-do                # kill or park (see below)
npm run clickup -- main-moved --pr <n> [--dry-run]               # after a merge: tell every in-flight ticket whether main moved under it
```

Every write reads itself back (`CLAUDE.md`, engineering rule 5). An answer
that says the request landed proves only that; the door reads the ticket again
and checks that the status, the description or the comment is what it sent,
and says so when it is not. The habit was learned on ClickUp, which accepted a
status its list did not have, sometimes saved a description empty, and
**deleted `> ` blockquote lines** from comments and descriptions without
saying so. The script refuses a blockquote before sending.

## The eight statuses — and the two that are yours

| Status | What it means | Whose move |
|---|---|---|
| `Requested` | you asked for it from the tracker page; nobody has specced it yet | machine (spec pass) |
| `Rework` | review sent it back — a branch and a PR already exist | machine |
| `Queued` | waiting for a build loop to pick it up | machine |
| `Building` | a loop is writing the code | machine |
| `In review` | a loop is checking that code against the task | machine |
| **`Needs your input`** | stuck — a question or decision only you can settle | **yours** |
| **`Ready to launch`** | built and independently verified, waiting for your go | **yours** |
| `Live` | merged and shipped — closed, out of your open view | — |

The two human statuses ask different things. `Needs your input` wants an
**answer**: a loop stopped and wrote you a plain-language question. `Ready to
launch` wants a **yes**: nothing is wrong, it is finished and waiting on the
merge only you authorize. On a normal day you can ignore the other six.

**`Requested` exists** so you can file work from the tracker page
("New request" in its header, or http://mac-mini.local:4180/new) without
opening Claude Code, and so the build loop never builds from your unspecced
words: no loop claims a `Requested` ticket, and a spec pass turns it into
`Queued` tickets for you to approve. It exists only in the tracker, never in
a ClickUp list.

**`Rework` exists** so a half-built ticket is never mistaken for one nobody
has started. loop-build drains every `Rework` ticket before any `Queued` one,
oldest first, priority ignored: priority says what to *start*; rework is not
started, it is finished.

Two rules keep it honest:

- **No loop ever puts a ticket into `Live`.** Only a merge does, and only you
  authorize a merge.
- **No loop ever takes a ticket out of `Needs your input` or `Ready to
  launch`.** Once handed to you it stays yours until you act. Your merge
  phrase on a `Ready to launch` ticket is you acting: the relay
  (`com.spirality.relay`, every 10 minutes) reads it, re-checks every gate,
  merges and moves the ticket. Your reply to the question card on a `Needs
  your input` ticket is you acting too: the same relay moves the ticket to
  `Queued`, `Rework` or `Live` by the contract's table, and notes on your
  reply that it did. On a ticket with no question card on it (one parked by
  hand) the relay cannot tell a new reply from an old one, so it leaves the
  ticket where it is and a session moves it. It re-reads the ticket right
  before the move, so a move you made yourself during the pass stands, and
  it reads the whole comment trail (ClickUp serves 25 at a time) so the
  ticket's PR is never missed on a long one.

`Live` is a **closed**-type status in ClickUp. That is what makes finished
work disappear from the open view. The click-by-click setup of this status
set is `docs/CLICKUP_SETUP.md`.

### Assignment is the handoff

Your "what needs me" is ClickUp's own **Assigned to me**, which spans every
space. Loops assign you when a ticket enters one of your two statuses and
clear assignees when it returns to a machine status; the `status` command
enforces both and verifies they stuck. A ticket in a machine status with you
still assigned is a bug.

### The operator card

Anything a loop puts in front of you arrives as one comment in a fixed shape,
posted by `ask` together with the status move so the two can never come apart:
your own words that caused the ticket (in a fence, verbatim), what's going on
in 50-100 plain words, and the ask under a red **NEEDED FROM DANE:** banner,
last on the card. An ask that spends money or cannot be undone must carry the
command that proves it, its real output, and when it was run.

Detail goes in the **description** (left, wide); the card is the only thing in
the **comments** (right, narrow).

### Killing and parking a ticket

There is no `Won't do` status. A ticket you decide against closes as `Live`
plus the **`wont-do`** tag and a comment saying nothing shipped. A ticket that
is real but not worth a queue slot right now closes as `Live` plus the
**`deferred`** tag, keeping its description and comments; reviving it is
setting the status back to `Queued`.

### Titles

The one rule for a ticket's name is the task-title skill
(`.claude/skills/task-title/SKILL.md`, next to the other skills): fewer than
12 words, an instruction, every key word in. It is kept in that one file, so
this page does not repeat it. The star beside a title on the Task Details page
offers three titles written to it (SP-775) and a field for your own. The titles
the operator changes are sent with every suggestion, and
`npm run clickup -- title-examples` prints them for a pass to read before it
names a ticket (SP-827).

A pull request's title is still the ticket's name, byte for byte.
`npm run clickup -- rename --task <id> --name "..."` changes a name, read back;
it refuses once a pull request is recorded, and warns on a name that breaks
the rule (SP-795).

## The two traces a ticket must carry

- **`PR opened: <url>`** — written by `pr-opened`, which first checks that the
  PR body links back to the ticket, then reads its own comment back with the
  same parser the review step uses.
- **`REVIEW: PASSED — …`** or **`REVIEW: sent back to Rework — …`** — written
  by `verdict`. `Ready to launch` is refused unless the newest verdict is a
  PASS, from both doors (`ask` and `status --no-card`).

A send-back counts its round. **The fourth is refused**: three send-backs
mean the spec was wrong, not the build, and the ticket goes to you with the
three reasons listed and named options (respec / split / drop).

## How to run it

**They run on the Mac Mini.** Since 2026-10-11 both lanes run unattended on
the Mac Mini (account `daneofearth`, checkout `~/WebApps/spirality`) as
launchd agents, `com.spirality.loop-build` and `com.spirality.loop-review`,
beside StarCaster's; since 2026-10-13 a third agent, `com.spirality.relay`,
runs the merge lane every 10 minutes (see "Merges: the relay" below), and a
fourth, `com.spirality.loop-intake`, specs the requests filed from the
tracker page (see "Requests: the intake lane" below). The
labels come from `launchdPrefix` in `spirality.project.json`. Each lane
keeps the committed `scripts/loop_runner.sh` alive
across crashes and reboots; each pass is a fresh headless Claude Code session
that pulls `main`, runs one skill, and sleeps 30 minutes. A pass has a
two-hour time limit. That is Spirality's own lanes. Another project's lanes
run from the same runner but on the Spirality release the tracker names for
that project, from a copy of Spirality kept at `~/loop-logs/releases/release-<n>`;
with none named they do not run (SP-276, `docs/INTEGRATION.md`, "How a
project's lanes run on their release"). `--status` prints a `release:` line
saying which. Nobody starts a loop by hand while those are loaded: a
second claimant makes the check-then-act claim unsound.

**Where the lanes' Claude sign-in comes from (SP-385).** A browser sign-in
(`claude login`) is kept in the Mini's keychain and ends on a fixed date that
renewing does not move; when it ends, every lane in every project stops.
So before each pass the runner reads `CLAUDE_CODE_OAUTH_TOKEN`, a long-lived
token made for unattended jobs, from the Doppler project and config named in
Spirality's own `spirality.project.json` (`dopplerProject`,
`dopplerConfig`), and hands it to that pass's `claude` process only. Every
project's lanes run from Spirality's folder, so this one token serves them
all. The value never reaches a log or a command line; the log says, under
each START line, either `this pass signs in to Claude with
CLAUDE_CODE_OAUTH_TOKEN from Doppler spirality/dev` or why it could not and
that `this pass uses this machine's own Claude sign-in` (the old way, kept as
the fallback). `npm run doctor` reports the key present or missing.

The how-to for Dane, every switch in one place, is
[SWITCHING_CLAUDE_ACCOUNTS.md](SWITCHING_CLAUDE_ACCOUNTS.md) (SP-649).

**One token per account, and a switch (SP-581).** Each Claude account's token
is stored once under its own name, `CLAUDE_CODE_OAUTH_TOKEN_<ACCOUNT>` (the
name you give it, upper-cased; letters, digits and `_`), and one value,
`CLAUDE_ACCOUNT=<account>`, in the same Doppler project and config says which
account the lanes use. Before each pass the runner reads the switch, then that
account's token, so a change of the switch moves every lane from its next pass
with no restart. The line under START then reads `this pass signs in to Claude
with CLAUDE_CODE_OAUTH_TOKEN_<ACCOUNT> (account <account>) from Doppler
spirality/dev`. With no switch, or a switch whose token is missing, empty or
not one word, the same line says so first and the pass uses the plain
`CLAUDE_CODE_OAUTH_TOKEN`, then the machine's own sign-in, exactly as before.
The plain key keeps working until it is retired. The names are written once,
in `scripts/lib/claude_account.sh`; no account name is written in the
repository.

**A switch lifts the other account's usage-limit pause (SP-640).** When a usage
limit stops a pass, the project's stand-down file now records `account`, the
account that pass signed in with (none for the plain key or the machine's own
sign-in). On each stood-down beat the runner reads the switch and passes it to
`loop_policy.mjs check --account <name>`; if the pause names a different
account, the file is removed, the log gets `lifted the usage-limit stand-down
set on account A (until …): the switch now names account B`, and the pass
starts. So a switch made on any machine frees every lane within one check (15
minutes at most). A pause with no account, one on the same account, a quiet
window and an unreadable switch hold exactly as before. To start lanes at once
on the Mini: `node scripts/lib/wakeLane.mjs <lane>`.

**A limit on one account moves the lanes to the next (SP-641).** Every account
with a stored token (the Doppler names `CLAUDE_CODE_OAUTH_TOKEN_<ACCOUNT>`,
listed by name only) is a candidate. The account `CLAUDE_ACCOUNT` names comes
first; the others follow in order of name. Each project keeps a record beside
its stand-down file, `<logDir>/<projectSlug>-claude-accounts` (JSON: for each
account a usage limit closed, when it resets; `inUse`, the account the last
pass used; `switchSeen`, the switch as last read; names and times, never a
token). When a limit closes a pass, the runner marks that account out until its
reset and, if another account still has quota, writes no stand-down: the lane
goes again at its usual wake time and the line under START says `... (account
B) from Doppler spirality/dev: account A is out until Dec 18 5:22pm MT`. A
rollover is housekeeping and asks nothing. Once the reset passes, the
preferred account is used again. Only when every account is out does the
runner write the stand-down (recorded against the switch's account, so only a
hand switch lifts it), until the earliest reset, and log `every Claude account
is out; the lanes pause until <time>, when account A resets`: that line is the
alarm, a fact and not a move of Dane's. A hand switch always wins: when
`CLAUDE_ACCOUNT` reads differently from `switchSeen`, that account's out mark
is cleared and it is used from the next pass. A third account joins with
`claude setup-token` and `bash scripts/claude_token_to_doppler.sh`, with no
code change. A record that is not JSON, a name list Doppler will not give, or
the plain key in use leaves the pass exactly as before; delete the record file
to make the lanes forget what they marked out. Each project's lanes find an
out account for themselves on their first pass.

**The paid API key, a last resort (SP-891).** Two optional Doppler names in the
lanes' config: `CLAUDE_PAID_API_KEY` (a pay-per-use Anthropic key) and
`CLAUDE_PAID_API` (`on`, or absent). Absent means every lane behaves exactly as
above, even with a key stored. Only Spirality's own lane runner may use it
(`LANE_MAY_USE_PAID_API`); an audit, the tracker's suggestions and every other
job never do. Order for each pass: a plan account with quota always comes
first. Only when every plan account is out, the switch is `on`, and
`npm run clickup -- paid-api-spend` answers `open` (anything else, a failure or
a missing command means no) does the pass sign in with the key. The key is
never stored or exported as `ANTHROPIC_API_KEY`, which Claude Code always
prefers when present: the runner removes that variable from itself, from every
plan pass, usage check and audit, and gives a paid pass the key under that name
in its own environment alone, with no `CLAUDE_CODE_OAUTH_TOKEN`. A paid pass
has no plan usage check (a key has no five-hour or weekly window), is recorded
with `--account paid_api`, and never marks a plan account out. The stand-down
written because every plan account is out carries `allOut`, which a pass on the
key looks past (`loop_policy.mjs check --paid`); the file stays, so switching
the key off brings the pause back, and when a plan account's out time ends the
next pass uses it with nobody doing anything. A lane let past that pause for the
key starts on the key or on a plan account with quota, and otherwise not at
all. Out of credit or a billing problem, a spend limit and a refused key are
each read from the last lines of a pass that failed
(`scripts/lib/paidApi.mjs`), logged as `PAID API: ...`, and pause paid passes
for an hour (`<lane>-paid-pause`) without falling back to another sign-in.
Before a paid pass starts, its runner writes a note named for the session,
`<lane>-paid-norecord.<session>` (the skill, the runner's process number and
when that runner started), and does not start the pass if it cannot. The note
goes once the spend is recorded, so a pass cut off by a restart is still
counted. A note whose pass is over holds back every paid pass until recording
that session works, or for a day when the session left no transcript. Passes
already running at the daily limit are not stopped, so a day can end somewhat
over it.

**A limit on one model holds back only the lanes on that model (SP-762).**
Claude names which limit it was: "You've hit your Fable limit" closes one model,
"your weekly limit" or "session limit" closes the whole account. On 2026-12-25 a
Fable limit stopped every lane of two projects while the Sonnet lanes still had
quota. The guard now reads the words between "your" and "limit" and, when they
name a model family from the Settings page's list (`scripts/lib/laneModels.mjs`),
the runner marks that model on that account in the same record (`models`: for
each account, each family, until when), apart from `out`: the account is not out,
no stand-down is written, and the tracker's own Claude runs and the lanes on
other models go on using it. Before each pass the account pick takes the pass's
model into account: it skips an account holding a mark for that model; if none
has it, the lane alone waits. A held lane starts no Claude, writes a dated `SKIP`
line naming the model and when it resumes (`SKIP /loop-review (no Claude account
has fable until Dec 27 5pm MT; Claude not started)`), beats as stood down, and
asks again after at most 15 minutes. It never moves to another model by itself:
picking another under Model per Lane on the Settings page, or changing Claude's
default (read before every pass from the project's `.claude/settings.local.json`,
`.claude/settings.json`, then `~/.claude/settings.json`; a default it cannot work
out runs, never held on a guess), frees it at the next check. A default lane
whose settings name no model uses the family its last limit named, kept for that
same model choice and default setting and forgotten when either changes. The
8-hour ceiling on a mark still applies, so a reset days away is tried again at
8 hours; the sentence then gives the real reset and the next try, and that retry
is the same wait. A hand switch of the account clears its model marks as well as
its out mark. The model check applies only with `usageLimitSleep` on. When the
account names cannot be listed, or the account record cannot be used, the lane
holds in 15-minute steps; with two accounts the sentence gives the earliest real
reset over all of them, apart from the earliest next try. A lane signed in with
no account name sleeps alone until the reset, and that sleep never reads the
Settings page. The first check of each
wait puts one plain line on the project's bus naming the lane, the model and the
time, once until a pass runs without a model limit (`scripts/lib/model_wait.sh`;
never an ALARM). Two limit lines in one pass: a whole-account limit wins, and a
model's reset is read from its own line. A runner started before this
change never asks for the new answers (`--model-aware`, `--model`), so it keeps
reading every limit as the whole account's until it restarts. WaveCenter runs its
own copy of this logic and needs its own ticket.

**A usage cutoff stops an account before the wall (SP-647).** With
`usageLimitSleep` on, each pass is preceded by one tiny Claude run (Haiku, no
tools, no MCP servers, in an empty folder) on the token the pass is about to
use (`scripts/lib/usageProbe.mjs`). Claude prints the account's usage with it
(`--output-format stream-json --verbose`: a `rate_limit_event` whose
`unifiedWindows` hold `five_hour` and `seven_day`, each `utilization` 0 to 1
and `resetsAt`), and `lib/usageCutoff.js` compares it with **Stop at Usage
(%)** on the Settings page (`usage.stop-at`, 50 to 100, default 95; 100 turns
it off). At or past the cutoff in either window, the lane writes a SKIP line
(`the account's weekly usage is 96%, at or past the 95% cutoff set on the
Settings page`) and marks the account out until that window resets, through
the same path as a limit that closed a pass: another account with quota is
used next, or every lane stands down (a stand-down is capped at 8 hours, so a
weekly reset days away is checked again then). Under the cutoff, the line
under START reads `usage check: usage five-hour 35%, weekly 92%, under the 95%
cutoff`. A check that fails or reports nothing runs the pass as before, and
four "over" answers in a row with no stand-down taking hold sleep the wake time
so the check never runs back to back. To read an account's usage by hand:
`node scripts/lib/usageProbe.mjs` (it signs in as `claude` does there).

To make and store a new one (a **browser login** on the Mini, by whoever
holds the Claude account the loops run on, then a **real secret value**):

```bash
claude setup-token                          # opens the browser; prints the token
bash scripts/claude_token_to_doppler.sh     # asks which account, then the token; it is not shown
```

The second asks which account the token is for (the token cannot say, so your
answer is the only record), prints `Stored: CLAUDE_CODE_OAUTH_TOKEN_<ACCOUNT>
is set in Doppler spirality/dev and reads back the same`, never the value, and
exits non-zero saying why if the write or the read-back fails. It then offers
to make that account the one the lanes use. To move the lanes between accounts
that already have a token, with no new token and no browser:

```bash
bash scripts/claude_account_switch.sh <account>   # refuses an account with no stored token; reads the switch back
```

The same switch, and adding an account, are on the tracker's Settings >
Pipeline Controls tab (SP-642, SP-665, SP-798): **AI Account** names the
account the lanes sign in with and lists every stored one with its usage, and
the project's operator selects one and presses **Switch to:**. Adding one there
runs `claude setup-token` on the Mini in a terminal of its own
(`tracker/claudeSetupToken.mjs`, through macOS's `expect`): the operator opens
its link, pastes the one-time code back, and the token goes from that run to
Doppler on standard input. It is never sent to the page, logged or put on a
command line. The steps are in
[SWITCHING_CLAUDE_ACCOUNTS.md](SWITCHING_CLAUDE_ACCOUNTS.md), section 4.
Reporting > API Usage keeps **Account in Use**, read-only, with a link to
Settings.
The tracker writes `CLAUDE_ACCOUNT` through its own Doppler token (the file the
manifest's `dopplerWriteTokenFile` names; the lanes' token stays read-only),
reads it back, wakes the three lanes so a usage-limit pause on the old account
lifts at once (SP-640), and shows the new account only after the read-back. A
refused account, write or read-back says why on the page and leaves the old
account showing. When a usage limit has moved the lanes to the next stored
account (SP-641), **AI Account** shows that account and says the switch's
account is out until when. Without that file the page shows the account and says the
control is off.

Each lane's next pass reads the switch and token; nothing needs restarting for
the lanes. A setup-token lasts
about a year: make the next one before it ends, and whenever the account the
loops run on changes.

**Which Claude account the lanes bill.** A pass that signs in with the
token bills the account that made the token. `claude setup-token` takes that
account from whoever is signed in to claude.ai in the browser it opens, not
from the Mini's Claude Code sign-in. So signing the Mini in to another
account (`claude auth logout`, then `claude auth login`) moves only the
passes that fall back to the machine's own sign-in, and each lane's log says
under every START line which one a pass used. To move the loops to another
account whose token is already stored, run `claude_account_switch.sh` with its
name. To add an account, sign the Mini's browser in to claude.ai as that account first, then
make and store its token as above. The tracker's suggestions still read the
plain key, once at start, until SP-582. The token cannot say whose it is: it may only run
requests, so neither `claude auth status` with it set nor the account
profile names an email. Check the browser before you run `claude setup-token`;
that is the only record of the account.

On 2026-12-10 Dane switched the Mini and the MacBook from one of his
Claude accounts to the other. He found the account he was switching to was
already at 65 percent of its week, while he believed the loops had been on
the other one since the weekend. The Mini's own sign-in had been on the
other account on 2026-12-06. But that night at 10:46 PM a token made on the
Mini went into Doppler, and from 2026-12-07 on about 85 percent of lane
passes used it. Switching the Mini's sign-in had not moved them.

The tracker's own Claude runs, the Add Task box's title suggestions and the
next-task suggestions (`tracker/titleSuggest.mjs`, `tracker/nextSuggest.mjs`),
use the same token (SP-390) and follow the same account switch as the lanes
(SP-582): the account `CLAUDE_ACCOUNT` names, whose token is
`CLAUDE_CODE_OAUTH_TOKEN_<ACCOUNT>`, else the plain `CLAUDE_CODE_OAUTH_TOKEN`,
else the machine's own sign-in. The tracker reads them from the same Doppler
project and config when it starts and again at most every three minutes
(`loadClaudeToken` in `tracker/server.mjs`, kept by
`tracker/claudeSignIn.mjs`), and hands the token to those runs only, so a
switch changed in Doppler reaches the suggestions within a few minutes with
no restart. Its log says `title and next-task suggestions: signed in with the
long-lived CLAUDE_CODE_OAUTH_TOKEN_<ACCOUNT> (account <name>) from Doppler
spirality/dev (the value is not shown).` or why not, and then they use the
plain key or the machine's own sign-in as before. It writes a line only when
that changes. A read that fails after a good one keeps the good token and
says so once.

So the question is never "shall I start one", it is "what is it doing":

```bash
ssh mac-mini 'cd ~/WebApps/spirality && ./scripts/install_loop_runner.sh --status'   # installed? alive? lock? last pass?
ssh mac-mini 'tail -40 ~/loop-logs/spirality-loop-build.log'                          # what the last build pass said
ssh mac-mini 'tail -40 ~/loop-logs/spirality-loop-review.log'
ssh mac-mini 'tail -40 ~/loop-logs/spirality-loop-intake.log'
```

Three things the log can say that need a person:

- **"THIS PASS COULD NOT SIGN IN TO CLAUDE."** The sign-in that pass used
  ended or was revoked; the line says which. With the Doppler token: make a
  new one (`claude setup-token`) and store it
  (`bash scripts/claude_token_to_doppler.sh`), above; the next pass reads it.
  With the Mini's own sign-in: best is the same two steps, so it does not
  happen again; or sign in again (`claude login`) at the Mini's own screen or
  Screen Sharing (an ssh sign-in does not reach launchd) and restart the
  jobs: `launchctl kickstart -k gui/$(id -u)/com.spirality.loop-build` and
  the same for `loop-review` and `loop-intake`.
- **"ALARM: the Claude sign-in the lanes on … use ends as early as …"**, on
  the bus, not only in the log (SP-388): Claude printed its warning that this
  sign-in has an end date, and that date is a week away or less. Same fix as
  above, before the date: `claude setup-token`, then
  `bash scripts/claude_token_to_doppler.sh`. Said at most once a day.
- **"ALARM: the lanes of … reach Doppler unscoped"**, on the bus once per
  project (SP-610), then a `Fixed:` line when a later pass is scoped. The
  runner's `LANE DOPPLER NOT SCOPED` log line, said where Dane sees it. Fix:
  `docs/ONBOARDING_A_PROJECT.md`, "Gap: another project's lanes are not scoped
  yet". A stamp in the lane's watchdog folder keeps it to one post.
- **"hit the time limit"** twice on one ticket: a gate that will not go green.
  Read the ticket and hand it back or `ask`.
- **Nothing written for hours** while the queue has work: `--status` says
  whether the runner is alive. A stale lock clears itself on the next start.
  When every lane's log stopped in the same minute, the Mini's desktop
  session ended and nothing starts until Dane is logged in again:
  [MINI_CRASHES.md](MINI_CRASHES.md#when-the-desktop-session-ends-and-the-mini-keeps-running).
- **`SKIP /loop-build (no work: …; Claude not started)`** is normal (SP-292).
  Before each pass the runner asks the tracker, with no AI, whether the lane
  has anything to do (`scripts/work_check.sh`: claimable tickets for build,
  `In review` for review, `Requested` for intake, leaving out a ticket
  with a pull request already or one intake's newest note gave up on, unless
  Dane has written since: `--unbuilt --not-given-up`, SP-724), and skips the Claude
  session when it has nothing, so a short wake time costs no quota on an
  empty queue. A check that cannot tell starts the pass, so a ticket is never
  held up by it. The first pass after a runner starts always runs, and so
  does one at least every 6 hours (`LOOP_IDLE_PASS_EVERY_SECONDS`, 0 turns
  skipping off), so an expired Claude sign-in still shows within hours.
- **`PAUSED /loop-build`** is normal while the lane or the whole pipeline is
  paused on the Settings page (or the page cannot be read: the runner fails
  safe). It is written on every wake the runner holds off, so the heartbeat
  (`npm run heartbeat`, SP-266) counts a paused lane as alive and does not
  raise an alarm the moment it is unpaused. It is never a pass.

**Merges: the relay.** The third job, `com.spirality.relay`, runs
`scripts/run_relay.sh` every 10 minutes (the default; launchd starts it every
minute and it runs a pass when the wake time set on the tracker's Settings
page is up, SP-236): one `npm run clickup -- relay` pass
that reads every `Ready to launch` ticket, and when your comment is exactly a
merge phrase (`merge`, `merge it`, `ship it`, `approve`; the list is
`mergePhrases` in `spirality.project.json`) re-checks every gate (ticket still
`Ready to launch`, your comment newer than a PASS verdict, a recorded PR that
is open, green, current and conflict-free), squash-merges it, and moves the
ticket to `Live` (or back to `Queued` when the description has a `Next
slice:` line). A refused gate is written on the ticket once, naming the gate,
and your word stays good: the next pass merges on it when the reason clears.
"merge PR #N" is not a phrase and does nothing.

After each pass the relay runs the heartbeat (`npm run heartbeat -- --check`,
SP-266): one alarm on the bus for a lane that has gone quiet. It also prints
one `disk:` line, the free space on the disk holding the log folder, and posts
a warning when it is below the Settings page's Disk Space warning limit
(20 GB by default) and an `ALARM:` below its alarm limit (5 GB), each at most
once every 6 hours, with one closing line once space is back (SP-447). Every
project's relay runs on the same Mini, so only the tracker's home project
watches the disk and only it has the two limits. A read that fails says
`disk: cannot tell (<why>)`, never fine.

A project whose config lists `autoMergeLanes` (StarCaster's Lanes A and B,
Spirality's Lane A for tests and documents; WaveCenter lists none) also gets the auto-merge lanes from the
same pass: an eligible ticket is announced, and when its hour ends with no
comment from you the relay merges it through those same gates, one pull
request at a time (the merge window), and moves it on exactly as above.
"stop auto-merging" on any ticket or the bus stops them until "resume
auto-merging". The rules, and what is texted to you, are in `docs/LOOP_CONTRACT.md`, "The
auto-merge lanes".

```bash
ssh mac-mini 'tail -40 ~/loop-logs/spirality-relay.log'                                # what the last relay pass said
ssh mac-mini 'cd ~/WebApps/spirality && npm run clickup -- relay --dry-run'           # what it WOULD do now, writing nothing
```

If `--status` shows the relay is not loaded, a session has to merge: tell one
**"merge PR #N"**.

**Requests: the intake lane.** The fourth job, `com.spirality.loop-intake`,
runs the `loop-intake` skill every 30 minutes through the same
`scripts/loop_runner.sh`, with its own lock
(`~/loop-logs/spirality-loop-intake.lock`) and log
(`~/loop-logs/spirality-loop-intake.log`); the only lock it shares with the
other lanes is the brief one around pulling `main`. One pass takes the
oldest `Requested` ticket, writes the spec (your words stay verbatim under
`## Asked`), files further slices when it is more than one pull request, and
moves every ticket to `Needs your input` with a card: reply **"go"** to
queue it, or say what to change. With no request waiting, a pass writes
nothing and logs one line saying so. It signs in to the tracker as itself
(`TRACKER_TOKEN_LOOP_INTAKE`, docs/TRACKER_MVP.md "Sign-ins"). To run a pass
now instead of waiting:

```bash
ssh mac-mini 'launchctl kickstart -k gui/$(id -u)/com.spirality.loop-intake'
```

### Starting one by hand — only when the Mini's agents are unloaded

Two commands, each in **its own session**, from any folder in the repo (the
loop makes its own worktree per task):

```
/loop 30m loop-build
/loop 30m loop-review
```

### Working on the Mini from the MacBook's VS Code

Dane's VS Code on the MacBook opens folders that live on the Mini, over SSH
(set up 2026-12-16, SP-605). A Claude session in that window runs on the Mini,
as `daneofearth`. From the MacBook Terminal, for any project's folder:

```bash
"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" --remote ssh-remote+mac-mini /Users/daneofearth/WebApps/<project>
```

- **Use the full path above.** On the MacBook the short command `code` opens
  Cursor, a different editor.
- **It is the Mini when** the window's bottom-left corner says
  `SSH: mac-mini`. In a Claude session, `pwd` starts with
  `/Users/daneofearth`; on the MacBook it starts with `/Users/mentor`.
- **To open Claude,** press Cmd+Shift+P, keep the `>` already in the box, and
  run `Claude Code: Open in New Tab`. The Claude icon at the editor's top
  right shows only while a file is open.
- **That folder is the lanes' folder too.** Each lane pass starts from it and
  pulls `main`, so leave it on `main` and make changes in a worktree
  ([DOCTRINE.md](DOCTRINE.md) 6.1).

Two extensions make it work: Remote - SSH (`ms-vscode-remote.remote-ssh`) in
VS Code on the MacBook, and Claude Code (`anthropic.claude-code`) on the
Mini's side. If the Mini is rebuilt, the second has to be installed again: in
the connected window's Extensions list, choose "Install in SSH: mac-mini".

### Which leftover worktrees can go

Every build and review pass makes a worktree under `.claude/worktrees/`, and
no pass removes its own: the relay clears the finished ones every hour
(below). To see which are finished (SP-421):

```bash
npm run clickup -- stale-worktrees
```

One tab-separated line per worktree: folder, branch (or `(detached)`),
pushed or not, uncommitted edits or clean, its pull request and that pull
request's state, its ticket and the ticket's status, then a flag and why.

- `STALE`: the pull request is merged or closed, or the ticket is Live, Done
  or closed, or the ticket sits where nothing builds on the branch. A clean
  worktree with no pull request whose commit is already on `main` is STALE
  too. A review pass's `<branch>-review` checkout counts as `<branch>`'s,
  and so does a checkout that is only clean merges of `main` on top of a pull
  request's head (SP-662).
- `UNPUSHED`: the branch never reached GitHub and has no pull request: what
  a dead pass leaves behind.
- `ACTIVE`: anything else, including an open pull request that names no
  ticket.
- `UNKNOWN`: something could not be read, and the line says what. Never
  STALE.

A count line ends the list. The pull requests come from one
`gh pr list --state all`, and a ticket is read only for an open pull request.
Plain, the command **deletes nothing and writes nothing**. Exit 0 when the
list finished; 1 when the worktrees or the pull requests could not be listed
at all.

To clear the finished ones (SP-434), look first, then remove:

```bash
npm run clickup -- stale-worktrees --remove --dry-run   # what would go; changes nothing
npm run clickup -- stale-worktrees --remove             # removes them
```

With `--remove`, the list is replaced by one line per worktree:

- `removed <folder> (branch <branch> deleted)`: a `STALE` worktree with no
  uncommitted edits, taken out with `git worktree remove` (never forced, so
  git itself refuses one with edits), and its pull request is merged or
  closed and the branch holds no commit that is not in that pull request or
  on `main`, so its local branch went too.
- `removed <folder> (branch kept: <why>)`: the worktree went but the branch
  stays, because there is no pull request (a review pass's `-review`
  checkout of a commit already on `main`), the pull request is still open
  (the worktree is STALE because its ticket is Live), or the branch has
  commits after its pull request (a name reused for new work) or could not
  be checked. A detached worktree says `(detached, no branch)`.
- `kept <folder>: <why>`: every `UNPUSHED`, `ACTIVE` and `UNKNOWN` worktree,
  any `STALE` one with uncommitted edits (or whose edits git could not read),
  the worktree the command is running from, and a `STALE` one with no pull
  request that is not a `-review` checkout: a build pass's fresh worktree
  looks exactly like that until it writes its first file, so it is kept.
  And any `STALE` one made, or last moved by git (a commit, merge or
  checkout in it), under six hours ago, or whose time could not be read
  (SP-444): run every day beside the lanes, the clean-up can meet a pass's
  worktree in any shape, such as a fresh one whose branch name an old merged
  pull request used, or a catch-up whose pull request merged while it waited
  on the checks. The time comes from the worktree's `.git` file and its own
  reflog, never its index, which any `git status` rewrites.
- `FAILED <folder>: <git's first error line>`: git refused. The rest still
  run, and the command exits 1.

**A merged pull request's folder has to pass more (SP-662).** It is kept,
with a `kept` line naming the first file or program, when:

- it has an uncommitted or untracked file;
- it has a commit that is missing from GitHub (in neither the pull request nor
  any `origin` branch). A clean merge of `main` onto the pull request's head is
  not one, when git makes the same files from the same two parents; a merge
  holding hand edits is;
- it is locked (this keeps any worktree, merged or not);
- a running program is standing in it, has a file in it open (`lsof`) or names
  it on its command line (`ps`);
- it holds an ignored file that is not rebuildable: `node_modules`,
  `.DS_Store`, `coverage`, or the manifest's `rebuildableIgnored`
  (`docs/PROJECT_MANIFEST.md`). A project with no list is not checked for
  ignored files: one line in the log says so and names them;
- or any of those checks could not be read.

A closed pull request, or none, keeps the rules above.

**Slimming (SP-812).** Only below the disk manager's first level (`disk.clean-gb`,
50 GB by default), the same `--remove` run also clears the worktrees it kept:
oldest idle first, it deletes their installed packages and build output (git-ignored
folders named `node_modules`, `.next`, `.nuxt`, `.turbo`, `.svelte-kit` or on the
manifest's `slimmableFolders`; never a file, `.env*`, `supabase/` or anything else
the clean-up's wider rebuildable list holds) and stops the moment free space is back
above the limit. Idle means nothing in it changed for six hours, no program uses it
(Docker mounts included), it is not locked, it has a pull request, and its ticket was
read and is not in Building (the ticket, the last-used time, the files and the
programs are read again just before each deletion; a folder written in the last six
hours, a root-level `node_modules` aside, counts as in use; a nested `node_modules`,
a listed folder holding a `.env*` or `supabase` file, and a pull request naming no
ticket are all kept; it stops starting new worktrees 600 seconds into the command;
`--no-slim`, which the sweep for projects on their own copy of the loop passes, turns
it off). A pass that takes such a worktree up again always runs
`npm ci` first (both skills say so), because a run stopped part way can leave a
half-deleted `node_modules`. One line, `packages cleared: N worktrees, X recovered,
F failed`, goes to the log and the relay line.

`--dry-run` prints the same lines as `would remove ...` and runs no git
removal and no branch delete. A count line ends it: removed, kept, failed,
and the space recovered, measured before each removal.
Only local branches are ever deleted, never a remote one, and the command
never runs `git worktree prune`. It still makes no tracker write.

**The relay runs it every hour (SP-444; hourly since SP-662).** On 2026-11-30 the leftover
worktrees filled the Mini's disk, so each project's relay pass now runs
`stale-worktrees --remove` for that project
(`scripts/lib/relay_worktree_cleanup.sh`), after the watchdogs:

- **Once an hour.** `<logDir>/<slug>-relay.worktree-cleanup` holds when the
  last run finished. A wake less than an hour after it skips the step and
  prints nothing. A run finished when the command printed its count line,
  even when it exits 1 because git refused some removals (a refusal repeats
  every time, so retrying the whole scan each wake would change
  nothing): its `FAILED` lines wait in the log file for a person. A run
  stopped at its limit, or one that printed no count line, writes no stamp,
  so the next wake tries again. A stamp that could not be written says so,
  and the next wake runs again. Delete the file to have the next wake run it.
- **Its own time limit**, `RELAY_WORKTREE_CLEANUP_LIMIT_SECONDS` (default
  900), since a first run may remove hundreds.
- **One line in the relay log**: `[relay] worktrees: <the count line>`
  (with `exit 1: git refused some removals` when it did), or
  `[relay] worktrees: the clean-up FAILED (exit <n>: ...)`. Each worktree's
  own line is in `<logDir>/<slug>-worktree-cleanup.log`, overwritten on
  every run.
- **A clean-up that keeps failing says so on the bus (SP-508).**
  `<logDir>/<slug>-relay.worktree-cleanup.failures` counts failed runs in a
  row (the `FAILED` line, or a count line with one or more failed); a
  finished run with `0 failed` resets it. The second failed run in a row
  posts one message on the project's bus naming the project, what failed and
  the log file, and no more than one every 6 hours per project, however many
  runs go on failing. A dry run or a project with no bus posts nothing and
  says so in the relay log; a post that does not land is one line and is
  tried again on the next failed run. The sweep counts each project on its
  own.
- **It never changes the relay pass's verdict** or stops it, like the
  watchdogs.
- `./scripts/run_relay.sh --dry-run` runs `stale-worktrees --remove
  --dry-run` whatever the stamp says, prints the `would be removed` count,
  and writes neither the stamp nor the log file.

Spirality's own relay also runs it for each project whose relay runs its own
wizard copy (SP-500), a project whose manifest sets `ownLanes` included
(SP-807; SP-662 had left it out): `ownLanes` stops the installer, releases and
lane tokens, not this clean-up. After the sweep the relay reads, for every
project with a `*.relay.plist` on the machine, when its last clean-up finished
(`<logDir>/<lane>-relay.worktree-cleanup`). A project more than 24 hours behind,
with no usable stamp after its first day, or one the sweep had to skip puts one
message starting `ALARM:` on Spirality's bus (texted to Dane), at most one a
day per project; a project paused on the Settings page raises none.

### Running an audit on the Mini (SP-850, SP-858, SP-862)

`commands/audit/SKILL.md` is the one place the steps of an audit are written.
`npm run audit` runs it on the Mini with nobody watching:

```bash
npm run audit -- --project <checkout folder> --level light|standard|deep   # the bare -- matters; standard and Spirality itself are the defaults
npm run audit -- --level light --foreground                                # attached, to watch it
```

Without the bare `--`, npm keeps `--project` and `--level` for itself; the
command notices (`npm_config_project`) and refuses with exit 2.

In order, `scripts/audit.mjs`: ends any run a restart cut off; refuses (exit
3, nothing filed) when an audit already runs for **any** project (one lock,
`<logDir>/audit.lock`), the pipeline or the project is paused, a usage limit is
in force, or the project's Spirality release has no `commands/audit/SKILL.md`;
files the report ticket (`lib/auditReport.js`); and starts `scripts/run_audit.sh`
as a one-off launchd job (a property list that is not kept alive) that removes itself when done.
Nothing new is installed, so nobody reruns the installer.

`run_audit.sh` signs in as the lanes do (`scripts/lib/lane_signin.sh`), makes
its own temporary folder (`scripts/lib/pass_tmp.sh`) and starts a headless
Claude pass under the level's time limit (light 1 hour, standard 4, deep 6:
estimates, kept in `lib/auditReport.js`; the real length of each run goes on
its report's scope line). The pass has the lanes' tools **without Edit**, and
the lane hook that refuses merges and direct Doppler reads applies because the
run signs in with the loop-intake sign-in (`TRACKER_TOKEN_LOOP_INTAKE`). The
pass fills in the ticket's description; the script then checks the report
(`checkReport`) and hands the ticket to Dane with a card (`auditRun.mjs
finish`). Its log is `<logDir>/audit-<ticket>.log`, outside every repository.

When it goes wrong (the pass fails, hits its time limit or a usage limit, or
files a report that fails the check) the ticket's first line becomes `AUDIT
FAILED: <reason>. It ran for <time>.`, it goes to Dane with a Close card, and
the failed-job alarm (`scripts/report_job_failure.mjs`) is raised. A restart of
the Mini cannot be reported by the run itself: the next `npm run audit` and
each Spirality relay pass (`scripts/lib/relay_audit_sweep.sh`) find a lock
whose process is gone and mark the ticket the same way.

A report ticket is `Queued` and hand-run only while its audit runs, so three
readers treat it specially: the next audit skips a report whose first line says
`AUDIT RUNNING:` or `AUDIT FAILED:`; `lib/hangup.js` gives a running one its
level's time limit (plus 20 minutes) instead of 2 hours; and the empty-queue
work check (`scripts/lib/workCheck.mjs`) does not count it as work.

Once a month the relay also asks whether to audit each project
(`scripts/lib/relay_audit_cards.sh` runs `scripts/audit_cards.mjs`, SP-851): one
card per project on its own day of the month, and his answer starts
`npm run audit` or closes the card. The rules are in `docs/LOOP_CONTRACT.md`,
"A monthly audit card". A project on a release without the script skips the
step with one line.

After he answers the report's card, the relay files what he picked
(`scripts/lib/relay_audit_picks.sh` runs `scripts/audit_picks.mjs`, SP-855):
one `Requested` ticket per picked finding, tagged `audit`, a `Turned down:` line
on the report for each other finding, and a Close card. The rules are in
`docs/LOOP_CONTRACT.md`, "An audit's picks". A project on a release without the
script skips the step with one line.

### The temporary-folder sweep

Tests and a few scripts leave folders in the machine's per-user temporary
folder, which other programs share: 266,841 entries, about 3 GB, on
2026-12-21 (SP-664). Spirality's own relay sweeps it once a day
(`scripts/lib/relay_temp_leftovers.sh`, which runs `scripts/temp_leftovers.mjs`):

```bash
npm run temp-leftovers -- --dry-run     # per name start, how many would go, then the total and the space
```

An entry is removed only when **all** of this holds (`lib/tempLeftovers.js`
decides, and the first that fails is the reason it is kept): its name is a
listed start followed by exactly six letters or digits (the ending `mkdtemp`
and `mktemp` add, so a bare listed word is never a loose match); it sits
directly in the temporary folder; it belongs to this user; it is not a link;
nothing in it changed for 24 hours; no running program has anything in it open
(one `lsof` over this user's programs; if that cannot be read, nothing is
removed); and every fact could be read. Anything else is kept. A name that is
not on a list is never read, counted or named.

- **The lists.** Spirality's own name starts are in `lib/tempLeftovers.js`;
  `lib/tempLeftovers.test.js` reads the source and fails when a `mkdtemp`
  call uses a start that is not listed, so a new one cannot be forgotten.
  A start made with a lane's name in a shell `mktemp` is not listed: those
  scripts remove their own file. Other projects' starts come from the optional
  `tempLeftoverPrefixes` in their manifest (`docs/PROJECT_MANIFEST.md`), read
  for Spirality's own project, the project named by the relay's checkout and
  every project the machine's relay plists name; a project with no list is
  not swept, and an unusable list is named as a `PROBLEM` line and ignored.
- **The machine-wide `/private/tmp` (SP-809).** Build and review passes write
  there too, under names that start with a ticket id (`sp775r2`,
  `UB-44-preview`). A second daily sweep, `node scripts/temp_leftovers.mjs
  --ticket-names` (dry run: add `--dry-run`), takes a direct entry whose name
  starts with a known project's `trackerPrefix` (read from the manifests, any
  letter case), an optional hyphen and digits. It needs every keep above, and
  also keeps a registered git worktree (or a folder holding its own `.git`)
  and anything a running container mounts. A failed `lsof`, `git worktree
  list` or Docker read removes nothing and says so. Names that do not match
  (`claude-502`, `cc-socks`, `com.apple.*`) are never touched. It has its own
  stamp (`<slug>-relay.tmp-ticket-leftovers`), log file and relay line,
  `[relay] temp leftovers (/private/tmp): ...`.
- **Once a day.** `<logDir>/<slug>-relay.temp-leftovers` holds when the last
  run started; a wake less than 24 hours after it skips the step and prints
  nothing. Delete the file to have the next wake run it. A run that dies or
  stops at its limit is not run again until the next day, whose run carries
  on with what is left.
- **Its own time limit**, `RELAY_TEMP_LEFTOVERS_LIMIT_SECONDS` (default 600).
  A run that reaches it says so and stops cleanly.
- **One line in the relay log**: `[relay] temp leftovers: <N removed, K kept, F
  failed, <space> recovered>`, or `[relay] temp leftovers: the sweep FAILED
  (exit <n>: ...)`. The per-start lines (how many went and were kept, and why)
  and each `FAILED <path>: <why>` line are in
  `<logDir>/<slug>-temp-leftovers.log`, overwritten on every run. Every removal
  is read back: an entry still there is a `FAILED` line.
- **It never changes the relay pass's verdict** or stops it.
- `./scripts/run_relay.sh --dry-run` runs the sweep with `--dry-run` whatever
  the stamp says, and writes neither the stamp nor the log file.

### Installing or moving the runner

`./scripts/install_loop_runner.sh` on the machine that will own the loops,
from its **main checkout** (never a worktree). It refuses if `npm`, `node`,
`doppler`, `claude`, `git` or `gh` is missing. It installs all three jobs
(the two lanes and the relay); `--uninstall` removes all three. Before
installing on a second machine, uninstall on the first: two machines claiming
is the collision the lock exists to prevent.

**The checkout must sit on a clean `main`.** The runner pulls only a clean
`main`; on any other branch every pass runs that branch's code and never sees
merged work. `--status` prints a `WARNING` when this is so, and the installer
warns too. The runner was first installed from its own branch (it was not on
`main` yet), so once that pull request merges, put the Mini back:
`git -C ~/WebApps/spirality checkout main && git -C ~/WebApps/spirality pull`.

**A change to a plist in the installer is not done until the Mini runs it.**
Editing `scripts/install_loop_runner.sh` changes only what the installer
*would* write; the machine keeps running the old command until someone runs
the installer there. On 12/1 the nightly backup's plist still ran
`node tracker/backup.mjs` after the pull requests that made it run
`scripts/run_backup.sh` were Live, so the log trim and the backup-failure
ALARM never ran, and nothing said so (SP-499). Two things now say so.
`--status` prints a `command:` line per job: `up to date`, or `OUT OF DATE:
installed runs <old>, the installer now writes <new>. Run <the exact command>
to update it.` (a plain `--install` for a desktop-session job, `sudo ...
--system-tracker` for a system service). And once a day Spirality's own relay
posts one `Warning:` on the bus per project naming each out-of-date job and its
command: Spirality's own jobs, then each project whose relay runs Spirality's
script (their jobs come from the same installer, with `--project`). Nothing
when all match, and not the same list again on a later day. A project still on
its own wizard copy is not checked: its jobs run another program by design.
Only the command (`ProgramArguments`, item by item) is compared, so a different
environment value, working folder or start time is not reported; a lane's
interval is one of its arguments, so changing a default interval in
`loopSchedule.mjs` is. `--status` run from a worktree says it cannot compare
(a worktree's paths are never the installed jobs'), instead of calling every job
out of date (`scripts/lib/plistDrift.mjs`, `scripts/plist_drift.mjs`). Neither reruns the installer: a session never does
that on the Mini, and the system install needs Dane's `sudo`.

Your day:

1. **Morning:** run `loop-spec` in a session, answer its questions, approve
   the task list.
2. **During the day:** the loops build and review. Each `Ready to launch`
   ticket lands in *Assigned to me* with a preview link and test steps.
3. **When you're ready:** comment **`merge`** (or `merge it`, `ship it`,
   `approve`) on the ticket, the whole comment and nothing else. The relay
   merges within ten minutes, only with the `verify` check green, then sets
   the ticket `Live`. If the relay is not running, tell a session
   **"merge PR #N"**.
4. **When a ticket asks you a question** (`Needs your input`): answer as a
   comment on the ticket and move it back to `Queued` (or tell a session to).

### What the `verify` gate is

`npm run verify` is the ONE name for the definition of done. CI runs it on
every pull request; the build loop runs it before opening a PR; the review
loop runs it again. Today it parses every script and runs the unit tests. As
the app grows, each new kind of check (typecheck, build, browser test) is
added to that script, and every lane inherits it at once.

### Safety — why this is wired the way it is

- `main` is what ships. A hook refuses edits on `main`; every change is a
  branch, a PR and a green check.
- No loop merges on its own judgement. Ever. `Ready to launch` is a request,
  not an action; only your exact merge phrase releases it, and the relay that
  carries it out is your hands, not a decision-maker.
- A lane cannot merge or read a secret, whatever a ticket says (SP-446). A
  lane runs as your GitHub account with Bash, and `main` asks only for the
  verify check, so one `gh pr merge` from a lane, prompted by text in a
  ticket, would merge a green pull request. In a session the runner started
  (it exports `LOOP_RUNNER_PID` and `TRACKER_TOKEN_NAME`),
  `scripts/hooks/block_lane_merge_and_secrets.cjs` refuses `gh pr merge`,
  `gh api` aimed at a merge or at branch protection, any direct `doppler`
  call except `doppler me` and `doppler secrets --only-names`, and any
  command naming `TRACKER_TOKEN_OPERATOR`. The door (`npm run clickup`) runs
  Doppler itself and is untouched; a session started by hand is untouched.
  It reads the command's text, so it is a speed bump, not a wall: a lane that
  writes a script and runs it gets round it.
- Every write to ClickUp is verified by reading it back.
- Urgent priority is yours alone; the script refuses to set it without a
  written claim that you asked.
- The repository is public. The review loop greps every diff for anything
  that looks like a key.

## The work log

`docs/work-log/` is a plain-English record, one file per merged PR, named
`<YYYY-MM-DD>-<branch>.md` and written inside the PR it describes. One file
per entry means two PRs built at the same time never conflict on the log
(when every entry went at the top of one shared file, they always did).
`ls -r docs/work-log` lists it newest first. `docs/WORK-LOG.md` holds the
entries from before 2026-10-29 and is closed to new ones. An entry's heading
carries no PR number (it goes in with the first push); the merge commit that
added the file has it: `git log --format=%s -- docs/work-log/<file>`. The log is for
you, not for the machine.

## Cost

A loop is an agent running continuously, so it spends tokens whether the
output is good or not. Start with one build loop on small, self-checking
work, confirm the value, then widen.

## First-time setup checklist

This is Spirality's own first setup. For a new project (its repository,
config, Doppler keys, tracker project and loop lanes), use
[`docs/ONBOARDING_A_PROJECT.md`](ONBOARDING_A_PROJECT.md), which also lists
what is still missing.

1. ✅ The **Loop Queue** list exists in the Spirality space (2026-10-11).
2. ⬜ Its statuses are the seven above, in order, with `Live` closed —
   `docs/CLICKUP_SETUP.md`, done by Dane in the ClickUp web app.
3. ✅ The three skills live in `.claude/skills/`.
4. ✅ Doppler holds the ClickUp token in `spirality/dev` (as a reference to
   StarCaster's, so there is one token to rotate). `npm run clickup -- whoami`
   prints "Token valid. Acting as: …".
5. ⬜ A dry run: one `loop-build` pass on the smallest ticket, then one
   `loop-review` pass, before trusting it with the rest.
6. ✅ The scheduled runner on the Mac Mini (2026-10-11).
