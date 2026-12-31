# The loop contract

This is the one written statement of how a ticket moves through the
development loop that builds StarCaster and Spirality. (WaveCenter keeps its
own door and uses the tracker only through its API, WC-278.) Each
project links here instead of restating it. If a project's own docs and this
file disagree, this file is right and the project's docs are a bug.

The code these rules describe is Spirality's own, which every project's
lanes run from this repository. As of 2026-11-30 (SP-459) it is:
`lib/loopStatuses.js`, `lib/machineComment.js`, `lib/operatorCard.js`,
`lib/costlyAsk.js`, `lib/mergeOnComment.js`, `lib/waitingOnOperator.js`,
`lib/loopTrail.js`, `lib/sendBackRounds.js`, `lib/busRelayPlan.js`,
`lib/autoMergeLane.js`, `lib/clickupTicketLink.js`, `lib/wipCap.js`,
`lib/fileHold.js`, `lib/waitsOn.js`, the ticket script `scripts/clickup.mjs`
(`npm run clickup`) and its two tracker doors,
`scripts/tracker/apiTracker.mjs` and `scripts/tracker/clickupTracker.mjs`.
A rule that names a file names Spirality's copy unless it says otherwise.
Each lane (intake, build, review) first saves and reads the project's context
documents with `npm run clickup -- context-docs --to <folder>` (SP-501) *(skill rule)*.
Where a rule exists because something went wrong, the incident is named with
its date, so the next person to want to "simplify" it can see what it costs.

Three kinds of rule appear below, and the difference matters:

- **Code rules**: the script refuses or acts on its own. These are what the
  code does today.
- **Skill rules**: written in the loop's skill file and followed by the agent;
  no script checks them. Each is marked *(skill rule)*.
- **Conventions**: how a project's queue is set up or how the team works;
  nothing in code reads them. Each is marked *(convention)*.

Some refusals have a **written override**: a flag that walks past the
refusal and leaves a line in the session's transcript saying so. Every one is
named where its rule is stated. An override is for a person who has checked
by eye, never a loop's shortcut.

## The words used here

- **Ticket**: one piece of work in a project's queue in **the tracker**
  (`SP-12`, `SC-7`, `WC-3`). On a project still on ClickUp it is a task in
  that project's **Loop Queue** list.
- **Loop**: an agent session that runs one step of the work on a timer.
  There are three: `loop-spec` writes tickets (run by hand, with Dane),
  `loop-build` turns a ticket into a pull request, `loop-review` checks that
  pull request independently.
- **Pull request (PR)**: the proposed code change on GitHub, waiting to be
  merged into `main`.
- **The operator**: Dane. The only person who decides what ships.
- **The machine**: any loop, script or relay. Never a person.
- **The relay**: a pass that runs every few minutes, reads Dane's comments on
  tickets in his two statuses and carries out what they say. StarCaster's is
  `bus-relay`. Spirality's is `npm run clickup -- relay` (the launchd job
  `<launchdPrefix>.relay`, every 10 minutes), built from the package's
  `mergeOnComment` and `busRelayPlan`; it carries out the **merge phrase** on
  `Ready to launch` and the **hand-back** on `Needs your input`. WaveCenter
  does not run one: it stays separate (WC-278).

## The eight statuses

Every ticket is in exactly one of these, shown here in display order (the
code's `STAGE_ORDER`, which is how the scripts print them; a board on a
project still on ClickUp may order its columns differently, see "Known
differences today"):

| Status | What it means | Whose move |
|---|---|---|
| `Requested` | Dane asked for it from the tracker page; nobody has specced it yet | machine (loop-intake) |
| `Rework` | review sent it back; a branch, an open PR and review notes already exist | machine |
| `Queued` | waiting for a build loop to pick it up | machine |
| `Building` | a build loop has claimed it and is writing the code | machine |
| `In review` | the PR is open and waiting for, or getting, an independent review | machine |
| **`Needs your input`** | a loop has stopped and asked Dane a question only he can settle | **Dane** |
| **`Ready to launch`** | built, independently reviewed, green; waiting for Dane's word to merge | **Dane** |
| `Live` | merged and shipped (or deliberately closed); out of the open view | nobody |

The two in bold are **Dane's statuses** and ask different things of him:
`Needs your input` wants an **answer**, `Ready to launch` wants a **yes**.
On a normal day he can ignore the other six.

`Requested` is first on the board and no build loop claims it: the build
loop never builds from his unspecced words. The intake pass (`loop-intake`,
its own lane on the Mini) turns each request into specced tickets and hands
every one to him in `Needs your input`; his "go" queues it. It exists only in the tracker (see "Known differences
today").

Facts about the queue itself:

- `Live` is the tracker's **finished** status (`TERMINAL_STATUSES` in
  `lib/loopStatuses.js`), not merely the last one. That is what makes
  finished work leave the open view. On a project still on ClickUp the same
  holds only because its list makes `Live` a closed-type status.
  *(Convention there: list setup. No code checks it.)*
- `Live` is the **only** finished status the loop's own status list names
  (Dane's decision, 2026-09-02). `complete`, `closed` and `done` are not
  synonyms. The work-in-progress count (`lib/wipCap.js`) reports a
  ticket wearing one of them by name as unrecognised; other readers (the
  `Waits on:` check in `scripts/clickup.mjs`, for one) treat any status of a
  closed or done type as finished. Before that decision two parts of StarCaster disagreed
  about what "done" meant, four names against one, and both were steering
  the loop at once.
- There is no `Won't do` status. A ticket that is not going to be built is
  closed as `Live` with the `wont-do` tag and a comment saying what was
  decided. A real finding not worth a slot is tagged `deferred` instead.
  *(Convention: no code reads either tag.)*

### Why `Rework` is its own status (2026-08-31)

A send-back used to return to `Queued`, where it looked exactly like work
nobody had started. "52 queued" read as 52 fresh tickets when six were
half-built with open PRs; send-backs lost their place in line, so
normal-priority rework never beat fresh high-priority work (#419, #446, #447
and #449 went stale that way); and the work-in-progress count lied. Dane
named the status: "Recycle" was rejected because recycling loses the thing's
form, and here the branch, PR and notes all survive.

## Who may move a ticket, and how

Every move goes through the ticket script (`npm run clickup -- <command>`,
which keeps its old name and talks to whichever tracker the project's
`spirality.project.json` names), never the claude.ai ClickUp connector and
never a ClickUp web page, because the script is the only door with the
checks on it. Every write is read back before the command reports success.

| From | To | Who | How, and what has to be true |
|---|---|---|---|
| `Requested` | `Needs your input` | loop-intake | `ask`, one request per pass, the oldest first. Before the move the description is the spec in `loop-spec`'s shape with his words verbatim under a first `## Asked` heading, and the card's `@@ASKED` is those words; `@@NEEDED` says reply "go" to queue it, or what to change. A request too big for one pull request is sliced: each further slice is filed in `Requested` (so no build loop can claim it) and handed over the same way. A request too unclear to spec gets the question on the card and nothing else changes. *(Skill rule: the door checks the card, not the spec.)* |
| `Rework` or `Queued` | `Building` | loop-build | `claim`. It reads the ticket's status itself and refuses (exit 3) if that status is not `Rework` or `Queued`; then it hands over to `status` guarded on the status it just read. `status` reads the ticket again, refuses if it has moved, and only then writes. That is still check-then-write, not an atomic swap: the guard narrows the window in which two passes can both claim, it does not close it, which is why only one build loop runs per project. The guard is on what `claim` read, not on what `queue --claimable` listed: a ticket listed as `Queued` that has since moved to `Rework` is still claimed. |
| `Building` | `In review` | loop-build | *(Skill rule.)* Only after the PR is open, its body links the ticket, and `pr-opened` has recorded it on the ticket (see "Markers"). `status` does not check for a PR. |
| `Building` | `Needs your input` | loop-build | `ask`, with an operator card. Used when the gates fail and the fix is out of scope, the ticket is too vague, or the work is too big for one pass. |
| `In review` | `Ready to launch` | loop-review | `verdict --pass --commit <sha> --if-status "In review"`, then `ask --status "Ready to launch"`. `ask` refuses unless the newest review verdict on the ticket is a PASS. |
| *(no ticket)* | `In review` | the relay's weekly Dependabot step | `npm run dependabot:tickets` (SP-844), once a week on a Monday afternoon (Mountain time) or the next pass after a missed one: one ticket per open Dependabot pull request, tagged `dependabot`, type `operational`, started by `agent`, filed straight into `In review` because the code already exists. It adds `Ticket: <link>` to the end of the pull request's body, then runs `pr-opened`. A ticket filed but never recorded is finished, never filed twice. *(Skill rule plus the script's own checks; see "A Dependabot ticket".)* |
| `Rework`, `Queued` or `In review` | `Live` | the relay's weekly Dependabot step | The same step, for a `dependabot` ticket whose pull request is no longer open: merged, `fixup-live`; closed without merging, `status --status Live` then `classify --outcome wont-do` and a note (naming the newer pull request when Dependabot's own comment does). `loop-review` ends such a ticket at once when it finds its pull request already ended (the same commands), so the lane never re-takes it until Monday. A ticket in `Building` is left for the next check; one in `Needs your input` or `Ready to launch` is Dane's and is left alone. |
| *(no ticket)* | `Queued` | the relay's rulebook step | `npm run rulebook:tickets` (SP-870), at most once an hour: one catch-up ticket when the project's `rulebookCommit` is behind the shared UX rulebook's newest commit in a file `sharedRulebook` names, or none is recorded. Tagged `rulebook`, type `ux`, started by `agent`, filed straight into `Queued` (Dane, SP-870, 2026-12-29: "A"). While one is open a further change adds one comment to it, never a second ticket. *(Script's own checks; see "A rulebook catch-up ticket".)* |
| *(no ticket)* | `Queued`, then `Needs your input` | the relay's monthly audit card step | `npm run audit:cards` (SP-851), on every relay pass: on the project's day of the month, after noon Mountain time, one ticket in the project's own queue ("Decide on the <Month Year> audit of <Project>", type `operational`, tag `audit-card`, started by `agent`, a `Hand-run session only` line), filed in `Queued` and handed over at once with `ask`. A ticket filed but not handed over is finished on the next pass, never filed twice (see "A monthly audit card"). *(Skill rule plus the script's own checks.)* |
| `Queued` | `Live` | the relay's monthly audit card step | The same step, for a card the hand-back returned to `Queued` with his answer: a level (or A, B, `go`) starts `npm run audit` and closes the card `Live`, outcome `done`; skip (or C, or a close phrase) closes it `Live`, outcome `wont-do`, with a note naming the next card's earliest date. An audit whose report was filed but could not run closes it `Live`, outcome `wont-do`, with a note naming the report. An answer it cannot read gets one more card (`Queued` to `Needs your input`, `--after-his-answer`). |
| `Queued` | `Needs your input` | the relay's audit picks step | `npm run audit:picks` (SP-855), on every relay pass: an audit's report ticket (tag `audit-report`, the `Filed by: npm run audit` line, a finished report with findings) that Dane answered, back in `Queued` by the hand-back, gets one `Requested` ticket per finding he picked (see "An audit's picks"), then `ask --status "Needs your input" --after-his-answer` with a Close card. A reply it cannot read gets one more card instead, and files nothing. A card whose move fails is posted at most twice, then once more an hour later, so a tracker that recovers finishes the hand-back. *(Skill rule plus the script's own checks.)* |
| `Rework`, `Queued`, `Building` or `In review` | `Live` | loop-build or loop-review | `fixup-live --if-status <status>`, for a ticket whose work GitHub reads as already merged: a catch-up ticket's PR ("Find out why PR #N ... will not merge": no `PR opened:` line of its own, a `- PR:` line under `## The branch`, SP-288), or the ticket's own recorded PR, merged under another ticket's merge or by hand (SP-406). An own PR whose merge is already recorded anywhere on the ticket (it is in a later round: a next slice, or a question asked between slices), or a description with a `Next slice:` line, is left alone. It moves the ticket, reads it back, clears assignees and posts one note naming the merge; Dane is never asked. `ask` refuses such a ticket, and refuses a second card on a ticket already in that status of his whose card he has not answered. |
| `In review` | `Rework` | loop-review | `verdict --fail --if-status "In review"`, then `status --status Rework --if-status "In review"`. |
| `In review` | `Needs your input` | loop-review | `ask`. Required instead of a fourth send-back (see "Four rounds, then ask"). |
| `Needs your input` | `Queued`, `Rework` or `Live` | Dane, or anyone else on the project, by replying | The relay moves it on his reply, or on a teammate's: any person's reply (an author of kind `human`) to the card is the answer, except after an answer already acted on, when only his own reply moves it again (SP-302). The relay reads the ticket's PR state first, then decides. If his reply answers a machine-written question card and is a close phrase ("close it") → `Live`, whatever that PR state says: it closes the ticket even when its PR is still open (that PR is left untouched and the note says so) or its state could not be read. With no card on the ticket (for example one parked by `status --no-card`), a close phrase is not treated specially and goes by the PR like any other reply (Spirality's relay does not move a ticket with no card at all; see "Known differences today"). Any other reply goes by the ticket's PR: none, or closed unmerged → `Queued`; still open → `Rework`; already merged → `Live`; state cannot be read → nothing moves. **A merge choice (SP-506):** when the newest card carries a `Merge choice: <letter>` line in its ask (`ask` checks the letter is one of the card's options and the ticket has a `PR opened:` line, and refuses a lettered option that offers a merge without it), his own reply that is exactly that letter or a merge phrase runs the same merge step as on `Ready to launch`, every gate included; a refusal is said once under his reply and the ticket stays here, never `Rework`. A teammate's reply is never a merge. A merge phrase on a card with no merge choice (and an open PR) is not a merge and moves nothing: one reply under it says the card offered no merge. |
| `Ready to launch` | `Live` | Dane, by a merge phrase | The relay merges the PR and closes the ticket, after re-checking every gate (see "Merge phrases"). A merge that changes a file the tracker loads closes it only once the running tracker has that commit (`Live` waits for the running tracker, below). |
| `Ready to launch` | `Live`, or `Queued` for a `Next slice:` | The relay, with no word from Dane on this ticket | Its own recorded PR is already merged: under another ticket's merge word, by hand on GitHub, or by an earlier pass that could not record it (SP-406). The relay finishes it as it finishes a merge word on an already-merged PR (SP-216): the move first, read back, then one `Merged elsewhere: PR #N` note, the bus line and the main-moved notes. An open or closed-unmerged PR, one GitHub cannot read, or one whose merge is recorded on the ticket from an earlier round (a review verdict newer than the record) leaves the ticket where it is. Nothing is merged: the merge already happened. |
| `Ready to launch` | `Live` | The relay, with no word from Dane | **Only a project with auto-merge lanes**: StarCaster's A and B, Spirality's A (see "The auto-merge lanes"). |
| any | `Live` + `wont-do` tag | Dane's decision | Killing a ticket. *(Convention.)* |

Four rules sit over that table:

1. **Only `ask` may put a ticket into `Needs your input` or `Ready to
   launch`.** `status` refuses both. Since 2026-08-22, when two tickets
   reached `Ready to launch` with no passing review and Dane approved both in
   good faith, `ask` also refuses `Ready to launch` without a PASS verdict.
   Written overrides: `status --no-card` sets either status without a card
   (still refused into `Ready to launch` without a PASS), and
   `--operator-asked` (on `ask`, or on `status --no-card`) skips the PASS
   check.
   Both `ask` and `status --no-card` also refuse (exit 2, nothing written) to
   hand a ticket to Dane when **his own comment is already the newest** on
   it: a machine owes the next move, and handing it back would make him
   answer twice (2026-08-23). If the comments cannot be read they refuse with
   exit 1 rather than guess. Written override: `--after-his-answer`, for a
   genuinely new question.
   A `Ready to launch` card also hands over the pull request's database files:
   "Run this before you test.", then one SQL handoff block per file, above the
   merge instructions. `ask` refuses (exit 2) a card missing one, and exit 1
   when the files cannot be read (`DOCTRINE 6.5`, `sqlPaths` in
   `docs/PROJECT_MANIFEST.md`).
2. **No loop takes a ticket out of Dane's two statuses.** Once it is handed
   to him it stays handed to him until he acts. A loop that could quietly
   reclaim its own escalation would defeat the checkpoint. His reply is him
   acting; the relay is only his hands. One exception, which is
   bookkeeping, not a decision: a `Ready to launch` ticket whose own PR is
   already merged leaves for `Live` (SP-406), because nothing is left for him
   to do. *Auto-merge extension:* a project's
   auto-merge lanes take a `Ready to launch` ticket to `Live` after a one-hour
   window in which he did not object.
3. **No loop moves a ticket into `Live` on its own judgement.** A merge Dane
   authorized, or his own decision to close it, does. *Auto-merge
   extension:* a project's auto-merge lanes, which merge on a standing policy he
   ruled on instead of a per-ticket word.
4. **A pass never ends with its ticket in `Building`.** *(Skill rule.)* No
   loop claims from `Building`, so a ticket left there is unreachable, not
   late. Before a build pass reports, its ticket is in `In review`, handed
   back to `Rework` or `Queued` with a comment saying why, or escalated with
   `ask`.

### Assignment is the handoff signal

Moving a ticket into one of Dane's statuses **assigns Dane**. Moving it into
any machine status **clears every assignee**. `status` and `ask` both do this
themselves and verify it stuck, from the write's own response rather than a
second read. Written overrides on `status`: `--assign <id>` names the
assignee instead, `--clear-assignees` clears them even on a move into
Dane's status, and `--no-auto-assign` turns the rule off for that one move. Dane's one view is the tracker's Waiting on
You page, across every project (`lib/waitingOnOperator.js`, the same verdict
as `waiting`); a ticket in his status but not assigned to him is never
listed there as waiting on him, and is treated as a defect, not a cosmetic
slip. (On ClickUp the one view was its "Assigned to me".)

### The claim order

loop-build takes **every `Rework` ticket before any `Queued` one**:

- `Rework`: oldest first (by the ticket's creation date, not by when it was
  sent back), **priority ignored**. Priority says what to
  *start*; rework is not started, it is finished. Ordering it by priority
  recreated the same starvation one tier down.
- `Queued`: priority first (urgent, high, normal, low; anything else last),
  then place, then oldest first. A ticket's **place** is its place in the
  queue (1, 2, 3 ...), set by `POST /projects/<slug>/tickets/order` (SP-249):
  at the same priority, a ticket with a place comes before one without, lower
  place first. Ordering some tickets moves the project's other placed
  tickets nobody has started (`Requested`, `Queued`) down after them,
  keeping their order, so no two waiting tickets share a place; a started
  ticket is never rewritten by a reorder.
  Place never beats priority, and a ticket on a project still on ClickUp
  has none.

Every list of tickets in one status (`queue --status`, the Tasks page) uses
the same rule: priority, then place, then oldest.

`npm run clickup -- queue --claimable` prints them in exactly that order;
the first line is the one to take. A `Rework` ticket is finished on its
existing branch and PR, never on a second one.

### A ticket that waits on another (2026-10-27)

A ticket that builds on another says so on a line of its own in its
description:

```
Waits on: <ticket id or link>[, <ticket id or link> ...]
```

The line may sit in a list item, a quote or bold (`- **Waits on:** <id>`).
An id or link may be followed by the ticket's title, in quotes or in
brackets around quotes (`Waits on: SP-265, SP-271 ("Run a project's lanes
from Spirality's folder")`); the title is ignored and a comma inside it does
not split the line. A title is refused (the ticket held back) when it has a
link or any digit in it, since it might be naming another ticket, and inside
single quotes an apostrophe may sit only between two letters (SP-313).
Both `queue --claimable` and `claim` read it from the same text, the
markdown description, and apply the same rule:

- While any ticket it names is still open, **wherever that ticket lives**
  (this list or another), `queue --claimable` leaves it out and says on
  stderr which ticket it skipped and why, and `claim` refuses it (exit 3,
  nothing written).
- A named ticket that cannot be read (a misspelled id, say) holds it back
  the same way: `queue` says "could not be read", `claim` exits 1.
- A `Waits on:` line that names something that is not a ticket id or link
  (`aaa1 and bbb2`, `aaa1 (the API ticket)`, `aaa1; bbb2`) holds it back
  too, and says what it could not read. Separate ids with commas.

- **A hand-run-only line (SP-704)** holds a `Queued` ticket from the build
  runner's pass too: a line that starts `Only a hand-run session may build
  this ticket` or `Hand-run session only` (bold, a list item or a quote is
  fine), the second followed by the end of the line, a comma, colon, full stop
  or ` (`. `queue --claimable` says `skipped <id>: hand-run session only` and
  `claim` from the runner's pass refuses it (exit 3). A hand-run session may
  still claim it, and a `Rework` ticket is never skipped. The build pass
  re-checks the ticket's blockers by reading, and the runner's work check
  counts the skip as work so that happens.

Once every ticket it names is closed it takes its normal place in line.
Prose that mentions waiting does nothing; only the line counts
(`lib/waitsOn.js`).

**Why (2026-10-27):** the tracker plan had to be filed one wave at a time, so
a build loop could not start a step before the step it builds on had merged,
and Dane looked for the plan in the Loop Queue and could not find it.

**A loop of `Waits on:` lines (SP-476).** When open tickets wait on each other
in a ring (A on B and B on A, A on B on C on A, or a ticket naming itself),
the **oldest** ticket in the ring (by created date, ties by id) goes first:
the other tickets in its ring no longer hold it back, while anything else
still does (a ticket outside the ring that is still open or cannot be read,
an unreadable line, the same-file hold). The rest of the ring stays held
behind it, as does a ticket that only waits on the ring. `queue --claimable`
and `claim` both print the ring on stderr, `loop in Waits on: SP-458 ->
SP-468 -> SP-458; SP-458 (oldest) goes first`, and no description is ever
rewritten to break it. `describe` refuses (exit 2, nothing written) a body
whose `Waits on:` line would close a ring with the open tickets' current
lines, naming the ring and the id to drop. A new ticket filed with `task`
cannot close one, since nothing yet waits on it. **Why (2026-12-01):** SP-458
and SP-468 each waited on the other, two more tickets waited behind them, and
every pass printed "skipped ... still open" without ever saying that none of
the four could be claimed; SP-458 was the log rotation, while the request log
filled the disk.

### The files a ticket will likely change (2026-11-16)

Every ticket a loop files names the files it will likely change, on a line
of its own under `## Affected files / artifacts`:

```
Likely files: <path>[, <path> ...]
```

Each path is relative to the repository's top folder; paths are separated by
commas. For example:

```
## Affected files / artifacts
- `docs/LOOP_CONTRACT.md`
- `.claude/skills/loop-intake/SKILL.md`

Likely files: docs/LOOP_CONTRACT.md, .claude/skills/loop-intake/SKILL.md
```

It is a best guess, taken from the files read to write the spec. Once the
ticket has a pull request, the pull request's real files are recorded and
checked against it (SP-349), and the build lane's hold check reads the line
to keep two tickets that change the same file from being built side by side
(SP-351). It is never on the same line as `Waits on:`, which is read exactly
as before.

**Tickets that share a file wait on each other, in a chain.** A ticket whose
likely files share any path with a ticket still open (any status but `Live`
or closed) carries a `Waits on:` line naming that ticket. When it shares a
file with several, it names the **newest** of them, so they form a chain
(the first, then the second, then the third), never a fan of tickets all
waiting on one parent and built side by side. This holds for the slices of
one request as much as for tickets filed apart: each slice that shares a
file with an earlier slice waits on the slice just before it. The filer reads
the `Likely files:` lines of the open tickets in the queue before filing.
A second ticket sharing a file always waits; the build lane takes another
ticket in its place, so no pass is lost.

**Why (2026-11-16):** `Waits on:` was written only for "this needs that one
merged first", never for "these two change the same file". SP-308 and SP-309
both waited on SP-307 but not on each other, were built side by side and
clashed; SP-320 to SP-325 all waited only on SP-318 and clashed with one
another all day. Dane: "make a second ticket sharing a file always wait."

**Moving a ticket to the front.** When Dane asks for a ticket to be
fast-tracked, three changes do it, each read back:

1. Take off its `Waits on:` line every ticket that is there only because it
   shares a file. A ticket whose work it truly needs stays on the line.
2. Set its priority to High (`npm run clickup -- priority --task <id>
   --priority high --operator-asked`). Without this the older tickets are
   claimed first.
3. Fix each ticket that waited on it, by why it waited:
   - **Only for a shared file:** point it at the ticket the fast-tracked one
     used to wait on, so it keeps its place in the chain instead of moving up
     too.
   - **Because it truly needs the fast-tracked ticket's work:** leave the
     fast-tracked ticket on its `Waits on:` line, and add the old blocker
     beside it when the two share a file. Otherwise it could be claimed, and
     built, before the work it needs exists.

Nothing clashes: the file hold below still keeps two tickets that share a file
from being built side by side, and the tickets behind build on top of it. A new
ticket he asks to fast-track is filed at High with no same-file `Waits on:`
line. Dane approved these steps for SP-878, "Add pipeline video button beside
the filter bar on Reporting" (2026-12-30).

**The build lane holds a ticket that shares a file with work in flight
(SP-351).** Before it claims a `Queued` ticket, the build lane compares the
ticket's likely files with the files every open pull request changes (as the
tracker records them, SP-349) and with the likely files of every ticket in
`Building` that has no pull request yet. Any one shared file holds it:
`queue --claimable` leaves it out and `claim` refuses it (exit 3), both
through `lib/fileHold.js`, so the two cannot disagree. The lane says so on
the held ticket once (`queue --claimable --note-holds`), naming the tickets
and files that hold it, and builds another ticket in its place. A pull
request whose ticket is `Live` or closed holds nothing, so the held ticket
takes its normal place in line the moment those pull requests merge or close.
A hold never moves the ticket and is never waiting on Dane.

- **Only a ticket that will open a new pull request is held**: `Queued`, and
  not a merge fix-up ("Find out why PR #N ... will not merge"). A `Rework`
  ticket and a fix-up push to a pull request that already exists, so holding
  them cannot prevent the overlap, and two sharing a file would hold each
  other for ever. A ticket is never held by its own pull request.
- **A ticket with no `Likely files:` line** is read by the backticked paths
  under its `## Affected files / artifacts` heading. One that names no files
  at all is refused at `claim` (exit 2) while anything is in flight; the build
  pass works its files out from the spec and writes the line
  (`npm run clickup -- likely-files --task <id> --files <path>,<path>`),
  then claims again.
- **A tracker that keeps no pull request files** (ClickUp), or one that does
  not answer, skips the check and says so: like the work-in-progress cap, it
  fails open, because refusing on a passing outage would stop all work.

### An audit's report ticket (SP-862)

`npm run audit` files one ticket per audit, tagged `audit-report`, in `Queued`
and marked `Hand-run session only` so no build lane claims it. Its first line
says where the audit is:

- `AUDIT RUNNING: a <level> audit started <date> at <time> ...` while the run is on;
- `Scope: level <level>; project <name>; read <range>; <date>; took <time>.` once the report is in, followed by `Hand-run session only`, `Filed by: npm run audit`, `Findings: <N>` and the report, each finding headed `### N. Title` (`checkReport` in `lib/auditReport.js` is the one definition);
- `AUDIT FAILED: ... did not finish: <reason>. It ran for <time>.` when the run failed, was stopped, met a usage limit or filed a report that fails the check.

A finished or failed ticket is handed to Dane in `Needs your input` with a
card. Readers: a later audit takes the newest report whose first line starts
`Scope:`; the hang-up check gives a running one its level's time limit; the
build lane's empty-queue check does not count it as work.

### Two passes, one ticket (2026-08-22)

Claiming is check-then-act: read the status, compare, write. That is only
safe because every claim and every verdict names the status it expects
(`--if-status`) and refuses, writing nothing, if the ticket has moved. On
2026-08-22 at 3:41am two review passes checked the same PR at once; the
slower one, working from a 25-minute-old snapshot, wrote `Ready to launch`
over the faster one's FAIL and over a fresh `Building` claim. Since then:

- `verdict` refuses to run without `--if-status "In review"`. Written
  override: `verdict --no-guard`.
- A review **claims its ticket visibly before checking anything**, by setting
  the Loop note to `🔍 being checked — a review pass started <date> <time>`.
  *(Skill rule: `verdict` does not check for the note.)*

### Four rounds, then ask (2026-08-25)

A ticket may be sent back three times. On what would be the fourth, review
escalates to Dane with `ask` instead: three rounds means the spec was wrong,
not the builder. The round count is never stored; it is counted from the
`REVIEW:` verdict comments already on the ticket. `verdict --fail` refuses
the fourth send-back. Written override: `verdict --fourth-round-anyway`.

## A ticket's type, who started it and how it ended (2026-11-16)

Every ticket in the tracker carries three fields, so a report on
productivity can count a feature, a fix-up and a dropped ticket apart
instead of counting each as one finished ticket. They are part of this
contract, the same values in every project, and live in one place:
`lib/ticketClass.js`. Each is one of its values or none (a ticket filed
before the fields existed has none until it is given one). Tags stay tags;
these are fields, so a report never guesses from tags or titles.

The first field was called **Kind** until 2026-11-28, when Dane renamed it
**Type** (SP-426): the same four values (a fifth, `ux`, was added by SP-697), now `type` everywhere (the store's
column, the API, the door's `--type`, the pages). Every ticket kept its value,
and its history now reads `type`.

**Type**, exactly one, judged inside the project whose queue the ticket is in:

| Value | Means | For example |
|---|---|---|
| `feature` | Something new or changed that the project does. In Spirality the loop, the lanes, the relay, the watchdogs, the door and the tracker's pages are its features. A ticket that changes the tracker's Docs page is a Feature, not Documentation. | SP-295, the conflict report; SP-175 |
| `fix` | Something that should already work in the project and does not. | SP-100, the merge word ignored for hours |
| `operational` | Work that adds nothing new and exists only to keep things running. The test: if the pipeline had run perfectly, would this ticket exist? Merge-conflict fix-ups ("Resolve the merge conflict on PR #N", "Find out why PR #N will not merge"), re-running a failed step, unsticking a ticket, setting up a machine, rotating a key. The same in every project: a conflict on a StarCaster pull request is StarCaster operational work. | |
| `documentation` | The ticket's only output is written rules or explanations. The work log and the prompt log every ticket writes do not make it one. | SP-318, SP-315 |
| `ux` | A change to how the project's screens look, read or feel to use, with no new capability (in Spirality, the tracker's pages). It is also a kind of next-tasks run. | SP-648 |

**Started by**: `operator` (Dane), `client`, or `agent` (an agent session,
which is never a person).

**How it ended**, closed tickets only: `done`, `wont-do`, `duplicate` or
`test`. The tracker refuses an ending on an open ticket, and a ticket moved
back out of `Live` loses the ending it had in the same write. Before these
fields, a dropped ticket closed as `Live` with a `wont-do` or `deferred`
tag, and a test ticket carried `synthetic` or `loop-dryrun`, so every
report counted them as finished. Now no count of finished work counts a
`wont-do`, `duplicate` or `test` ending (`countsAsFinished` in
`lib/ticketClass.js`, SP-347): the Reporting page counts them apart, as
Closed Without Finishing, `stage-counts` as `notFinishedInWindow`, and the
throughput watchdog not at all, since a dropped ticket closing is not the
queue moving. A ticket with no ending recorded still counts as finished.

**When it finished** is the moment the ticket last moved to `Live`
(`finishedAt` in `tracker/pageData-reporting.mjs`): not Dane's click on
Merge, which only posts his merge word, and not the merge on GitHub. The move
usually follows the merge at once; it comes later when `Live` waits for the
running tracker, and not at all when a `Next slice:` line sends the ticket
back to `Queued` (both under "Merge phrases"). The Reporting page's Tasks by
Day chart puts a ticket on that moment's Mountain-time date, so a merge word
given just before midnight can count on the next day. A ticket moved back out
of `Live` counts nowhere until it returns, and then once, at its latest move.

Where they are set and read:

- `npm run clickup -- task ... --type t --started-by s` at filing (and
  `--outcome o` for a ticket filed closed), every value read back.
- `npm run clickup -- classify --task <id> [--type t] [--started-by s]
  [--outcome o]` afterwards, read back; `none` clears one.
- `get` prints `type:`, `started:` and `ended:`; `tickets --json` carries
  `type`, `startedBy` and `outcome`.
- The ticket page's Change This Ticket panel shows and changes all three;
  the Tasks page filters by each.

ClickUp keeps none of them: on a project still on ClickUp the class flags
are refused (exit 2) and nothing is written.

**The old name is gone.** A ticket's type was called `kind` until
2026-11-28 (SP-426). The tracker now refuses `kind` on a filing or a change
(400 `bad-field`, nothing saved), no answer carries it, and the door's
`classify` refuses `--kind` as an unknown option (exit 2, nothing written).

**Who sets them at filing (SP-346).** A new ticket never arrives blank.
When a filing does not say who started it, the tracker reads it from who
filed it (`lib/ticketClass.js`, `filedClass`): a loop's sign-in is `agent`,
the project's operator signed in as a person is `operator`, and any other
person (a teammate filing from an outside site) is `client`, with type
`fix` unless they named one. A type is never guessed for a loop. A ticket
a loop or watchdog files on its own (the merge-conflict catch-up, the bus's
team chat, a project's setup ticket) is `operational`, started by `agent`
(`LOOP_FILING_CLASS`). `loop-intake` proposes the type on each spec (a
`## Type` section, a sentence in the card's `@@CONTEXT`; a spec written
before the rename has a `## Kind` section, read the same) and sets it with
the started-by of the request it came from; Dane's "go" keeps it, and a reply
naming another type is applied by `loop-build` before it builds. `loop-spec`
sets both on what it files: `operator` when he asked for it, `agent` when the
session found it. A copy made with Clone keeps the original's type and
who started it. A value the filing gives, even `none`, is never replaced.

**Why (2026-11-16, SP-345):** 58 of Spirality's 344 tickets (17%) were
merge-conflict fix-ups the loop filed for itself, 9 of them on 2026-11-16
alone, and every one counted as a finished ticket beside the features.

## Who is talking: the author

**What the code does today (SP-26, 2026-11-14):** in the tracker every
comment carries its author, and every author is either a **person** or a
**machine** (an actor of kind `human` or `machine`). Each loop signs in with
its own machine seat (`loop-build`, `loop-review`, `relay`, `hand-run`, ...),
never with Dane's, so who wrote a comment is a fact read off the comment,
not a guess.

- A comment is **machine-written** when its author is a machine actor.
- A comment is **Dane's** when its author is his actor (the project's
  operator) and that actor is a person. Nothing in the text changes that:
  if he quotes or pastes a machine card, above or below his words, the
  comment is still his.
- The door hands every comment to the readers with its author's kind
  (`user.kind`, `human` or `machine`), and the readers ask that and nothing
  else (`isMachineAuthored`, `isOperatorAuthored` and `isPersonAuthored` in
  `lib/machineComment.js`). A comment whose author's kind could not be read
  is not counted as a machine's, and not as a teammate's either: it counts
  as a person's only when it is Dane's.
- A comment is **a teammate's** when its author is a person other than
  Dane. In `Needs your input` a teammate's reply answers the card the same
  as his: it takes the ticket off every Waiting on You list and the relay
  hands the ticket back on it. Two limits keep the list and the relay
  agreeing: a teammate's comment counts only when it answers a
  machine-written question card (a ticket parked with no card stays on his
  list, because the relay never moves it), and once an answer after the card
  has been acted on (its `[bus-relay-handback-done]` reply) and the ticket is
  parked there again by hand, only Dane's own word moves it, and only a word
  of his newer than that answer (an older one was overtaken by it). `ask`
  refuses a new card over a teammate's answer the relay would act on, as it
  does over his. Only Dane's own merge phrase merges, so in
  `Ready to launch` a teammate's comment changes nothing (SP-302, Dane's
  choice A, 2026-11-14: "Their reply is the answer: it leaves every list at
  once and the loop acts on it, but only your own merge merges a pull
  request.").
- No stamp is written. Comments imported from ClickUp keep the old
  `[machine] posted by a loop under Dane's token — not his word` line as
  history: the importer gave each one the author its stamp named, the
  readers ignore the line, and the tracker page leaves it off when it shows
  the comment.
- The ClickUp door, kept for a project still on ClickUp, posts every comment
  under Dane's token, so there the author cannot say who wrote it. That door
  alone still writes the stamp as the last line of each comment it posts,
  and turns it back into the same author kind on every read, so the readers
  ask one question on either tracker.

**Why (2026-09-01, then 2026-11-14):** on ClickUp, every loop posted under
Dane's token, so an `ask` card was read ten minutes later as Dane replying.
The relay handed the ticket back to `Queued`, it vanished from his "Assigned
to me", and a build loop would have built the very thing that had been
escalated. The stamp fixed that, but read the other way it could silence
him: a card he pasted under his own words made his whole comment read as a
machine's, and the auto-merge lane needed a second test (`quotesMachineText`)
to tell. In the tracker the author answers both, so the stamp was retired.

## Markers: the exact lines the loop reads back

These are the only comment shapes the machine acts on. Each has one writer
and is read back by the same parser its consumer uses; prose that merely
mentions the words does nothing.

### `PR opened: <url>`

```
PR opened: https://github.com/<owner>/<repo>/pull/<number>
```

`pr-opened` (loop-build, before it hands the ticket to review) writes it as
the first line of a comment. The reader accepts it at the start of **any**
line of a comment, not only the first. It is **the only** way a ticket names
its PR; PRs mentioned any other way in the comments are ignored. If there are
several, the newest wins, so a rebuilt ticket points at its latest PR.

`pr-opened` first checks the other direction: the PR body must carry a link
to this ticket, or it refuses (exit 4) and writes nothing. The check finds
the link anywhere in the body, not only on a line of its own, and accepts
`http://` as well as `https://`, and the `/t/<team id>/<id>` form as well as
`/t/<id>`. Then it reads its own comment back and fails the run if the merge
step could not parse it.

The PR title is the ticket's name, byte for byte. `pr-opened` does **not**
check this. In StarCaster the rule lives in `npm run ship`
(`pullRequestTitle.js`), which titles the PR from the ticket and only warns,
loudly, when it cannot; it never stops a ship over it. Elsewhere it is a
*(skill rule)*: `npm run clickup -- task-name --task <id>` prints the name
to copy, and nothing checks the copy.

### A monthly audit card (SP-851)

Once a month each project's own relay files one ticket asking Dane whether to
audit that project, with the facts he needs and a recommended level. His
answer starts the audit (SP-850's `npm run audit`) or closes the card until
next month. `scripts/audit_cards.mjs` acts (`lib/auditCards.js` decides,
`scripts/lib/relay_audit_cards.sh` is the relay step), with no AI:

- **When.** Each project has a day of the month from its place in the
  tracker's project list, oldest first: places 1, 2, 3 land on days 1, 3, 5,
  two apart, wrapping round after day 28 (`GET /releases` carries `place`;
  `npm run clickup -- release list --json` prints it). The card is filed on the first
  pass after noon Mountain time on that day; a Mini that was off files it at
  the next pass of the same month, once, and a month missed whole is not made
  up. The one exception is a project's first card: if its own day is missed or
  paused, it waits for its own day next month, so the projects stay spread out. No card sooner than 28 days after the last **finished** audit (a report
  whose first line is not a scope line, `AUDIT RUNNING:` or `AUDIT FAILED:`,
  is not one) or 21 days after the last card, and none while an earlier card
  is open, whatever its status. A paused project or pipeline gets none (a
  usage limit does not stop the question, only the audit); it is asked at the
  first pass after the pause ends, if that month's card is still due (a
  project's first card is the exception above). The step asks the pipeline's
  switch and the relay's own, not the build lane's. An answer counts for the
  month it was given in, even when the relay closes the card after midnight.
  A report's scope line writes its date as YYYY-MM-DD, which `checkReport`
  enforces.
- **The card.** A `Queued` ticket tagged `audit-card` with the `Hand-run
  session only` line, then `ask` with three options: A) run light or standard,
  whichever fits the count, B) run deep, C) skip this month. The recommendation
  follows `commands/audit/SKILL.md` "When to audit", with the figures held once
  in `lib/auditCards.js` (`LEVEL_FIGURES`): 100 or more merged pull requests,
  deep; 15 to 99, standard; 1 to 14, light; none, skip. A project never
  audited is recommended standard, and the card says the first audit reads the
  whole project. A project whose manifest sets `audit.changesOnly` (Spirality,
  by engineering rule 9) is never recommended deep and its light or standard
  run is started with `--changes-only`; he may still choose deep.
- **His answer**, read without AI, any case: `A`, `B`, `C`, `go` (the
  recommended option), `light`, `standard`, `deep`, `skip`, or a close phrase
  (which counts as skip). Run: `npm run audit` for the project at that level,
  the report ticket's link goes on the card, which closes `Live`, outcome
  `done`. Skip: `Live`, outcome `wont-do`, with the next card's date. An answer
  it cannot read starts nothing and is asked once more, naming what it could not
  read.
- **Safe to repeat.** Before starting an audit it looks for a report ticket
  (tag `audit-report`) filed since his answer, and links that instead of
  starting a second. If the audit command refuses (an audit already running,
  something paused, a usage limit), the card stays open, says why once, and each
  later pass tries again.
- **A failure** says `FAILED` and why, raises the failed-job alarm and returns
  exit 1; it never changes the relay's result. A project on an older release
  without the script skips the step with one line.

### An audit's picks (SP-855)

Dane answers an audit report's card once (file the recommended findings, file
all, file none, or type the numbers, such as `1, 3 and 5`). The relay's
hand-back moves the report back to `Queued`; then `scripts/audit_picks.mjs`
(`lib/auditPicks.js` for the decisions, `scripts/lib/relay_audit_picks.sh` for
the relay step) acts on it, on every pass, with no AI:

- **Which report.** Tagged `audit-report`, in `Queued`, carrying the
  `Filed by: npm run audit` line, a finished report that passes `checkReport`
  with at least one finding, and a person's comment newer than the report's
  newest card. A report filed by hand has no such line and is left alone. His
  reply is the newest person's comment after the newest card; a loop's comment
  never counts (`user.kind`, from `comments --json`).
- **The recommended set** is the report's `Recommended: <numbers>` line; with
  none, every finding whose Total is 5 or more.
- **Each picked finding** becomes a ticket in `Requested`, tagged `audit`,
  started by `agent`, named with the finding's title. Its description opens
  with `Audit finding: <report id> #<number>` and `Audit report: <link>`, then
  the finding's whole section; a line in that text that reads like one of the
  loop's own (`Waits on:`, `Likely files:`, `PR opened:`, `Hand-run session
  only`) is quoted so it cannot act. Two picked findings whose `Where` lines
  name one file are chained: the later one gets `Waits on:` every earlier
  ticket that shares a file with it (picked now or filed by an earlier reply). None goes to `Queued`: intake specs it and his "go" starts it.
- **The report** gains a `## Picks` section: `Filed: <title> - <link>` per
  ticket and `Turned down: <title>` per finding not filed, read back. A later
  reply rebuilds the section, so it always lists everything filed so far.
  Then it goes to him with a Close card (`--after-his-answer`, because his
  reply is still the newest comment).
- **Safe to repeat.** Before filing, the step reads every `audit` ticket made
  since the report and looks for the marker line; a finding already filed is
  never filed again, and a pass that stopped halfway finishes the rest.
- **A reply it cannot read** (free text, or a number not on the report) files
  nothing and posts one more card naming what it could not read; the card is
  newer than his reply, so nothing happens until he answers it. A card that
  was posted while its move to him failed is finished on the next pass, by
  posting that card once more and never a third time; each failure is noted
  once per reply. When the report names no recommended set and a finding's
  Total cannot be read, "A" files nothing and asks for numbers. A reply he
  writes while the step runs is read before every write and left for the next
  pass. The `Filed:` lines already on the report count as filed even when the
  ticket was moved or lost its tag.
- **A failure** is said on the report ticket (once, never repeated each pass),
  raises the failed-job alarm and returns exit 1; it never changes the relay's
  own result, and the next pass tries again. Security details stay in the
  tracker: the step's log lines name ticket ids and finding numbers only.

### A Dependabot ticket (SP-844)

Dependabot (GitHub's bot that proposes package updates) opens pull requests
no loop sees. Once a week each project's relay files a ticket for every open
one (`scripts/dependabot_tickets.mjs`, `lib/dependabotTickets.js`), in the
queue of the project the repository belongs to, so it is reviewed like other
work and reaches Dane as a merge card. Nothing merges without his word and
these tickets are in no auto-merge lane.

- **The name rule has one exception.** Dependabot writes the pull request's
  title and rewrites it, so the pull request keeps Dependabot's title and the
  ticket has its own readable name ("Review 4 npm-development package updates
  in Dependabot PR 85"). The "title is the ticket's name, byte for byte" rule
  above does not apply to a pull request Dependabot opened.
- **The link back** is added to the end of the pull request's body with the
  rest kept. If Dependabot later rewrites the body, the ticket still works:
  merging reads the ticket's `PR opened:` line, never the body. A body too
  long to take the link (GitHub's limit is 65,536 characters) has its own end
  cut, with a note saying so, so the link always fits.
- **Endings are retried.** A won't-do ending posts its note first, then moves
  the ticket to `Live`, then records the outcome; a step that did not land is
  redone next week, never skipped. A ticket filed but never recorded, whose
  pull request has merged, is recorded first and then closed. If a pull request
  is reopened after this step closed its ticket, a new ticket is filed; a
  ticket Dane closed himself is left alone.
- **A Live ticket with no outcome is settled once.** Its pull request decides:
  merged, `done`; closed unmerged, `wont-do`; still open, left (and read next
  week). Once settled it is never read again. Of several Live tickets for one
  pull request only the newest counts when deciding whether to file again.
- **An older release is skipped, not alarmed.** A project whose relay runs a
  named release without `scripts/dependabot_tickets.mjs` prints one line and
  carries on, with no alarm, until it moves to a release that has the step.
- **Pull request text is data.** Only package names and versions of a strict
  shape reach the ticket; it can never carry a `Waits on:` line, a `PR opened:`
  line or a heading.
- **A failed read says so.** If GitHub or the tracker cannot be read or a write
  does not read back, the step prints `FAILED`, does not mark the week done,
  tries again on the next pass and raises the failed-job alarm (at most once
  every 6 hours). It never reports "no updates waiting" after a failed read.

**Why (2026-08-22):** four approved tickets had no `PR opened:` comment, so
the merge step correctly refused to guess which PR they meant, and two of
those PRs had no ticket link either.

### A rulebook catch-up ticket (SP-870)

The shared UX rulebook lives in its own repository, and each project's copy
falls behind when it changes (UX-10, 2026-12-27: seven projects missed it and
nobody knew; `docs/DOCTRINE.md` 6.28). Each project's relay now compares the
commit its `rulebookCommit` setting records with the newest commit and files
the catch-up ticket itself (`scripts/rulebook_tickets.mjs`,
`lib/rulebookTickets.js`), in the queue of the project the checkout belongs
to, at most once an hour. The rulebook's repository, its display name and the
files that matter to an app are `sharedRulebook` in Spirality's own manifest,
read from the Spirality copy the relay runs from; both settings are in
`docs/PROJECT_MANIFEST.md`. Nothing here merges anything or edits another
project's files.

- **Behind** means a file `sharedRulebook` names differs between the recorded
  commit and the newest `main`. A change to any other file there files nothing.
- **No version recorded** files one ticket asking the project to record the
  commit its copy matches (or `"none"`) and catch up if behind. `"none"`, and the
  rulebook's own repository, file nothing.
- **The ticket** is tagged `rulebook`, type `ux`, started by `agent`, in
  `Queued`. It names the recorded and newest commits with a comparison link,
  lists each shared value added, changed or removed apart from the look
  values (by the stylesheet's `GROUP:` marks), lists the merged changes that
  touched the named files, repeats the two standing lines (an app with its
  own look meets a changed look rule and does not copy the value; recorded
  exceptions stay), and ends with `Rulebook commit: <newest>`, the line this
  step reads to know what the ticket covers.
- **Never two.** While a `rulebook` ticket is open, a further change adds one
  comment naming the newer commit (the comment carries the same
  `Rulebook commit:` line, so it is never repeated). A ticket in `Needs your
  input` or `Ready to launch` is left alone. A ticket closed as `done` while
  the project still records an older commit is an alarm; one closed as
  `wont-do` stays quiet until a named file changes again.
- **An older release is skipped, not alarmed.** A project whose relay runs a
  named release without `scripts/rulebook_tickets.mjs` prints one line and
  carries on, with no alarm.
- **GitHub text is data.** Only token names and values of a strict shape and
  commit subjects cut to plain characters reach a ticket, each on a list line,
  so none can carry a `Waits on:` line, a `PR opened:` line or a heading. No
  rulebook text is kept in this repository, which is public.
- **A failed read says so.** A GitHub or tracker read that fails, a recorded
  commit GitHub does not know, a comparison that is not a straight line
  forward, or a write that does not read back prints `FAILED`, does not mark
  the hour done, tries again on the next pass and raises the failed-job alarm
  (at most once every 6 hours). It never reports "up to date" after a failed
  read.

### `REVIEW: PASSED` and `REVIEW: sent back to Rework`

```
REVIEW: PASSED — <one-line note>
Reviewed commit: <the 40-character commit id review checked>
REVIEW: sent back to Rework — <one-line note>
```

Written only by `verdict` (loop-review). A line counts as a verdict if it
starts with `REVIEW`, an optional colon, and then `PASSED` or `SENT BACK`
(any letter case). The destination after "sent back to" is not read, so
older verdicts that say "sent back to Queued" still count as send-backs.

**A PASS names the commit it reviewed (SP-470).** `verdict --pass --commit
<sha>` writes the `Reviewed commit:` line, and refuses unless that commit is
the pull request's head on GitHub at that moment (a ticket with no pull
request at all, its own or one it was filed to unstick, needs none). The
relay merges only that commit: before merging it walks back from the
branch's head to it, and every commit on the way must be a merge of main
whose contents are exactly what git's own merge makes (the catch-ups the
relay does after each merge, SP-294). A catch-up ticket's own PASS on the
same branch counts too. Anything else, a PASS with no commit, or a branch
git cannot fetch is refused with a note, and `gh pr merge` always carries
`--match-head-commit` with the head it checked. **Why (SP-470, from the
SP-443 Bug Hunt):** "pushed after the review" was judged by a commit date,
which whoever pushes sets, and a project with no pre-merge step merged
whatever the branch held when the merge ran.

**Why the verdict words are required (2026-09-01):** the reader used to
accept any line starting with "Review". The operator card loop-review posts
beside a PASS contains a line starting "Review re-ran everything...", which
is newer than the verdict, so four approved tickets were refused overnight
with "the most recent review verdict is not a PASS".

### `MAIN MOVED:` — main changed under an in-flight ticket

```
MAIN MOVED: PR #<merged> -> PR #<this ticket's PR> — no-overlap | same-files | conflict | cannot-tell
```

Written by `main-moved`, which the relay runs after every merge it makes (a
session that merged by hand runs `npm run clickup -- main-moved --pr <n>`).
It goes on every ticket in `Building`, `In review` or `Rework` whose
recorded PR is still open against the same base, and never on Dane's two
statuses: each ticket's status is re-read just before its note is posted, so
one that moved to his statuses during the relay pass is skipped. A branch
that already contains the merged PR is not told. One ticket whose comments
cannot be read is reported and skipped; the rest are still told. The kind comes from `git merge-tree`, a merge done in memory with
no checkout: `no-overlap` (none of the same files, merges cleanly),
`same-files` (shared files, still merges cleanly), `conflict` (names the
files), `cannot-tell` (the check did not run, treated as `same-files`, never
as clean). The pair of PR numbers is the duplicate guard: one note per merge
per PR. `get` prints the newest one on its `main:` line.

What the loops do with it: loop-build merges `main` in and re-runs `verify`
before handing over to review on anything but `no-overlap`; loop-review sends
a `conflict` straight back to `Rework`, without spending a test pass first.
The note moves no status by itself.

**Why (2026-10-27, task 86bctjffu):** two tickets built at once branch from
the same `main`; the second learned the first had merged only at review or at
Dane's merge word, then went round the whole cycle again.

**`Ready to launch` is kept current too (SP-294).** Right after the same
merge, the relay checks every `Ready to launch` ticket whose recorded PR is
open against the same base, with the same in-memory `git merge-tree`. It
writes no `MAIN MOVED:` note there (his inbox is not a log); the only comment
it ever writes on his ticket is the `CONFLICT TICKET FILED:` line below:

- **Merges cleanly:** it catches the branch up through GitHub
  (`gh pr update-branch`, an ordinary merge of `main` in, never a force
  push), so CI re-runs and the PR is current and green when he says merge.
  No comment is written. While another PR holds the merge window it leaves
  the branch for his word, and a window that cannot be read is reported; it
  never takes the window, because a PR that lands only on his word would
  hold it for the full 45 minutes. While a catch-up ticket for that PR is
  still with the loops (Queued, Building, Rework or In review), its builder
  owns the branch and it is not touched.
- **Conflicts:** it files the catch-up ticket now ("Resolve the merge
  conflict on PR #N", since `git merge-tree` found the overlap), and writes
  the same `CONFLICT TICKET FILED:` comment on his ticket that the merge step
  writes at his word, so that step finds it on file and files no second. The
  branch is not touched.
- **Cannot tell:** nothing is done, and the pass reports it.

It moves no status and never resolves a conflict. His merge word, if already
given, still stands. A ticket that left `Ready to launch` during the pass is
skipped.

**Why (2026-11-13, SP-294):** a PR waiting on his word went stale silently,
and the conflict showed only when he said merge. Since 10/29 that happened to
70 of the 281 PRs that went live; his merge wait has a p90 of 8.6 hours, all
of it time the fix could have been under way.

### `[merge-on-comment]`: spent and unspent authorizations

When the relay acts on Dane's merge phrase, it writes a threaded reply on his
comment so the same answer is never posted twice:

```
[merge-on-comment] merged PR #<n> at <time> — <ISO timestamp>
[merge-on-comment] refused: <reason> — <ISO timestamp>
```

- **`merged ...` is spent forever.** That authorization is never looked at
  again; re-deciding a merged PR is the one mistake that cannot be undone.
- **`refused: ...` is not spent.** Every later pass re-decides it. While the
  same reason still holds, nothing new is posted; the moment the reason
  changes or goes away, it merges on his original word. He never has to say
  "merge" twice.
- A **conflict hand-off** (the branch conflicts with `main`) files a new
  `Queued` ticket in the Loop Queue for the build loop to catch the branch
  up; a person is needed only if filing that ticket fails, and the comment
  then says so in bold. The hand-off is a `refused:` marker, so it is not
  spent either. Older hand-offs written as `conflict hand-off on PR #<n>`
  with no `refused:` are read the same way.
- An unchanged hand-off is normally quiet, with two exceptions. A pass that
  has **just filed** the conflict ticket says so, because the actor is new.
  And a hand-off that has **stalled** is announced: no conflict ticket was
  filed (and the branch is not expected to clear on its own), the marker's
  time cannot be read, the hand-off is more than 24 hours old, or the same
  refusal has come back three or more times. The stall announcement goes to
  the **bus** (StarCaster's shared channel), not to the ticket; the ticket
  only gets its `[merge-on-comment]` marker re-stamped with a fresh time, and
  only if the bus post succeeded, so the next reminder is a day away and a
  failed post is retried next pass.
- The **newest** marker on the thread decides. A machine stamp (on a
  marker imported from ClickUp, or posted by the ClickUp door) is removed
  before the marker is read.

**Why (2026-08-22, 2026-08-23):** two tickets refused for a missing
`PR opened:` comment were fixed by hand minutes later and never looked at
again. The next day eleven `Ready to launch` tickets sat on approvals spent by
a conflict hand-off whose own comment promised "your merge still stands";
Dane said "merge" on one of them twice, four hours apart.

### `HELD BY HAND —`

A machine comment whose first line starts `HELD BY HAND —` tells the relay
that Dane is working the ticket in his own session: his comments are still
passed on, but the ticket is **not** handed back to the queue. A newer
question card from a loop ends the hold. Dane quoting the line is not a hold.

**Why (2026-10-03):** a ticket Dane was driving by hand went back to `Queued`
on his mid-task comment, and a build pass claimed it four minutes into his
own work.

## The operator card

Everything a loop puts in front of Dane is a short **card** in the comments
(the narrow right-hand column). Detail and the spec go in the ticket
**description** (the wide left-hand column). `ask` takes the card as plain
text. Each section marker stands **alone on its own line**, with the
section's text on the lines below it; text on the same line as a marker is
not accepted (the parser reads it as text before the first section and
refuses):

```
@@ASKED
his own words that caused this ticket, verbatim. Never invented.
@@WHEN
optional: when and where he said it
@@CONTEXT
the problem and the fix in plain English, 50 to 100 words
@@NEEDED
the specific ask, with named options where possible
Your move: Merge | Close | Reply — a short reason
@@EVIDENCE
required when the ask costs money, changes a plan, or cannot be undone
```

The rules `ask` enforces:

- `@@ASKED`, `@@CONTEXT` and `@@NEEDED` must be present and non-empty. No
  section may appear twice, and no text may sit before the first section.
- `@@CONTEXT` is **50 to 100 words**. Under 50 it cannot be acted on; over
  100 it is the wall of text the card replaced.
- `@@NEEDED` **ends with one line naming his move**: `Your move: Merge`,
  `Your move: Close` or `Your move: Reply`, then a short reason. The ticket
  page reads that line to draw the button for the move. A card never tells him to move
  a ticket himself ("move this ticket to Live yourself" is refused): the
  page cannot, and only the relay moves his tickets, on his word. *(SP-68,
  after SP-64's card asked exactly that.)*
- **A Reply card gives him an answer to click** (SP-626). `ask` puts the card
  through the ticket page's own rule (`answerControl` in
  `tracker/web/render-ticket.mjs`) and refuses it (exit 2, nothing posted)
  when the page would draw no button. These draw one: the answer in quotes on
  the move line (`Your move: Reply "restarted" once the command has run.`
  draws Restarted and posts `restarted`; `"set" or "missing"` draws two);
  lettered or numbered choices; and, when only a conversation can settle it,
  `Your move: Reply in VS Code — a short reason`, which draws the button that
  opens a chat about the ticket. A move line that asks two things (`"A" or
  "B", and whether …`) is refused: one click answers one question. **Why
  (2026-12-17):** the page had been taught one wording at a time, and nothing
  checked a card against it, so 89 of the 118 cards since December 1 that
  asked for anything but merge, close or go gave him nothing to press.
  The check uses the status the card is posted into: in Ready to launch only
  Merge, Close and a `Merge choice:` letter are acted on, so any other Reply
  card there is refused; a quoted merge or close word is refused anywhere, as
  its button would post with none of the real buttons' "are you sure" question.
  The chat does not release the ticket: only his own comment does, so the chat
  ends by giving him the one sentence to post.
- **Lettered or numbered choices carry a headline** (SP-588). Each option in
  `@@NEEDED` is one line in this form, so the ticket page can spell it out:
  `A) **Headline under 10 words.** Fuller description, under 50 words.`
  (numbered choices the same, `1) **…** …`). An option with no bold headline,
  a headline of 10 words or more, or a description of 50 or more is refused
  (exit 2, nothing posted) with a message naming the option. Example:
  `A) **Keep it on the Mini.** It stays where it runs today; nothing to set up.`
  Choices written inline in a sentence ("A (the Mini) or B (a hosted
  server)") stay allowed, and this check does not read them. Older cards are
  not rewritten.
- **A card that offers choices recommends one** (SP-742; Dane's rule of
  2026-12-22). Whenever the ticket page would draw the Your Answer dropdown,
  exactly one option carries a strength digit, ① (close to a coin flip) to ⑤
  (clear winner), and the card has a `Reason for Recommendation:` paragraph (20 to
  50 words) and a `Trade-offs:` paragraph, each starting its own line. `ask` reads the
  card with the page's own functions (`splitStrength`, `reasonBlocks`) and
  refuses it (exit 2, nothing posted) when any of the three is missing; the
  word count is guidance and is not checked. End the option with the digit:
  `A) **Keep it on the Mini.** It stays where it runs today. (Recommended) ④`.
  **Why (2026-12-24):** the rule lived only in Dane's private instructions, so
  5 of the 22 cards with choices in its first two days recommended nothing.
- **No `> ` blockquotes**, in a card or a description. ClickUp deletes
  quoted lines on save, silently, and the ClickUp door still serves a
  project on ClickUp. Quote Dane's words inside a fenced code
  block instead. `ask` refuses a blockquote in `@@ASKED`, `@@CONTEXT`,
  `@@NEEDED` and `@@EVIDENCE`; it does not check `@@WHEN`, so keeping
  blockquotes out of that one is on the writer.
- `@@EVIDENCE` is **required** when `@@NEEDED` asks for money (spend, buy,
  pay, subscribe...), a plan change (upgrade...) or something irreversible.
  It must hold a fenced block with the command and what it printed, and a
  line `@@MEASURED 8:04pm` saying when it was run, in his time.
- After posting, `ask` reads the comment back and fails if Dane's words did
  not survive.

The card renders with a red banner, `NEEDED FROM DANE:`, so he can find the
ask without reading.

**Why (2026-08-22):** two tickets stalled because the reasoning arrived as a
long comment in the narrowest column; one sat in his inbox for a day
demanding an answer that was never needed. The first two cards ever posted
lost his own words to the blockquote deletion. The evidence rule came from a
2026-08-23 escalation that asked him to upgrade a plan on a diagnosis that
re-measuring showed was wrong.

### What may be handed to Dane at all

Only four kinds of thing: a **real secret value**, a **billing screen**, a
**browser login**, or a **decision that is genuinely his**. The card says
which. Everything else, a loop does itself.

A real secret value is entered by Dane on the Doppler dashboard page for the
project and config, which the card links; never by a command, because the
Doppler command that sets a secret shows the value (`DOCTRINE 4.1`; `ask`
refuses a card that carries it). The card says, key by key, whether he makes
the value up or gets it from somewhere. His "done" is checked by name
(`doppler secrets --only-names`, which shows no values) before work goes on,
and a missing name gets a fresh card, not a build (2026-11-18, UB-7).

Restarting a project's own server is none of the four. A lane runs
`npm run clickup -- restart-server` itself (it restarts only the job the
project's `server` field names, and proves a new process answers) and never
puts the restart on a card. On 2026-12-17 a lane on CAS-262 asked Dane to
restart a server after a key was saved, because a new key changes no file and
the restart after a pull never fires (SP-628).

A question Dane has already answered is never put to him again. When his
answer needs work the lane that holds the ticket may not do (a hand-run
session's step, or another project's), the lane writes one plain note naming
his choice, the step and who takes it, leaves the ticket for a hand-run
session and files the step in the queue of the project that owns it. A card
that must still go to him opens with the answer it builds on and asks only
for what is new. On 2026-11-30 he answered "A" on CAS-28; the next lane pass
found the step was Spirality's and posted him a new A/B card re-asking the
same thing in other words, and he could not tell the options apart (SP-474).

### A card names a check, and the ticket moves on by itself (SP-627)

A card that asks him to save a key in Doppler carries one line in `@@NEEDED`,
above `Your move:`:

- `Check: secret NAME[, NAME ...]`: every name is saved in the project's own
  Doppler project and config (the ones `spirality.project.json` names). Names
  only are read, never a value, the way `npm run doctor` reads them.
- `Check: none <short reason>`: the card links the Doppler dashboard but no
  check applies (a key being replaced, whose name is there already).
- `Check: project NAME` (SP-629): the project's own read-only command of that
  name, listed under `cardChecks` in its settings file (`docs/PROJECT_MANIFEST.md`).
  The card carries the name only, never a command or an argument, so text on a
  ticket can never make the relay run something; the command comes from the
  settings file on the project's `main`. It exits 0 when the fact is true, 3
  when it is not true yet, and anything else (another exit, a time-out, a
  command that cannot start) means "cannot tell". Only 0 moves the ticket.

`ask` runs the check before it posts, and refuses (exit 2, nothing posted) when
it already passes (nothing to ask him), when Doppler cannot be read, when the
line cannot be understood, when a card that links the Doppler dashboard has
neither line, and when the line sits on a card with lettered or numbered
choices, a `Merge choice:` line, more than one answer on its `Your move:` line,
a move of Merge or Close, or an `@@EVIDENCE` block (money, or something that
cannot be undone). A decision, a merge and money stay his click.

On each pass the relay reads the newest question card of every ticket in
`Needs your input`. With no answer of his, no `HELD BY HAND` note and a check
on the card, it runs the check:

- every name present (or a project check exiting 0): the ticket goes to `Queued`, or to `Rework` when its pull
  request is open, the move is read back, and one note starting `CHECK PASSED:
  card <id> asked for ...` says what was seen and which card it answers. The
  same card is never acted on twice, so a ticket he parks here again by hand
  stays until he answers; a newer card is a new question;
- a name missing, or a project check exiting 3: nothing is written;
- Doppler cannot be read, or a project check cannot tell or names a check the
  settings do not list: nothing moves and the pass's own report says so;
- the ticket's pull request is merged, closed or unreadable: nothing moves.
  A check never takes a ticket to `Live`.

His answer is handled as it always was and the check is not used. `relay
--dry-run` says what it would move and writes nothing. The button stays for
anything a machine cannot see.

### A file link names a commit, never a branch (2026-11-09)

Every GitHub file link a loop writes on a ticket (a card, a test step, a
comment, a description) names a commit (`.../blob/<commit>/<path>`), `main`
for a file already on `main`, or the pull request's files tab
(`.../pull/<n>/files`). Never a branch: the relay merges with
`--delete-branch`, so a branch link goes dead the moment Dane merges. On
2026-11-04 he clicked "Read the page" on SP-105, a link to
`blob/setup-review/...`, and got GitHub's 404 (SP-178). `comment`, `ask`,
`describe`, `task`, `verdict` and `pr-opened` refuse a branch link outside a
fence, exit 2, nothing written.

## Merge phrases

On a ticket in `Ready to launch`, a comment from Dane that is **exactly** one
of these, the whole comment and nothing else, authorizes the merge:

```
merge
merge it
ship it
approve
```

Before matching, the formatting his editor adds is removed (code fences,
backticks, bold and italic markers, invisible characters), dash variants
(en dash, em dash, minus sign and similar) become a plain `-`, letter case
and repeated spaces are ignored, and trailing `.`, `!` and whitespace are
dropped. Anything longer is just a comment: "merge after the other one
lands" and "do not merge this yet" do nothing.

**Why the formatting is stripped (2026-09-01, 2026-09-06):** ClickUp turned a
pasted phrase into a code block, and later a formatted copy arrived as
`**resume auto-merging**`. Both times Dane typed the right words several
times and nothing happened. Strict must mean strict about what he said, not
what his editor did to it.

Before merging, the relay checks, on that pass, that:

1. the ticket is in `Ready to launch` **now** (the same word on any other
   status does nothing);
2. the comment is Dane's: his actor wrote it, and it is not a machine's (see
   "Who is talking");
3. the newest review verdict on the ticket is a PASS, **and his comment is
   not older than it** (one with the very same timestamp passes), so a
   "merge" from an earlier round cannot release a PR rebuilt since;
4. the ticket has a `PR opened:` line;
5. that PR passes GitHub's own reading (`githubGate` in
   `mergeOnComment.js`). The main points: it is open and not a draft; its
   checks are green (a PR with no checks is refused: unverified is not
   green; checks still running are waited on); and it does not conflict
   with `main`. If GitHub reports a conflict but `git merge-tree` merges
   `main` in cleanly, the two sources disagree, so no conflict is claimed:
   the relay merges `main` into the branch locally, pushes, and decides
   again on a later pass. If it is merely behind `main`, the relay catches it up and
   waits for checks to re-run rather than merging on a stale green. GitHub's
   unclear answers are never read as yes: `UNKNOWN` (still computing) is
   waited on, and `UNSTABLE` and `BLOCKED` are refused. Only `CLEAN` or
   `HAS_HOOKS` merges. The code is the full list.

A merge conflict is never resolved by a script (merging `main` in when git
finds no conflict is a catch-up, not a resolution). Any refusal is written on
the ticket in plain words, once (the stalled hand-off above is the
exception), and leaves the authorization unspent.

**Why (2026-08-21):** on 2026-08-20 three tickets Dane had approved by comment
sat unmerged for hours until a person noticed. The checkpoint was doing its
job; the wait after it was pure friction. The relay moves the hands, not the
decision.

**`Live` waits for the running tracker (SP-617).** When a merge changes a
file the tracker server loads (the watch list in `scripts/lib/trackerFiles.mjs`),
the ticket stays in its status (`Ready to launch`, or `Needs your input` for a
merge choice) with one note, "Merged. This goes Live once the tracker on the
Mini is running it (it restarts within a few minutes)." Every later relay pass
reads the tracker's `GET /api/running`; once that commit contains the merge, the
ticket moves to `Live`, read back, with "The tracker is now running this; Live."
`fixup-live` and the already-merged finish go through the same check. A merge
that touches nothing the server loads, and a project server other than the
tracker, go `Live` at the merge. Fifteen minutes after the merge with no
restart, the relay posts one note and one bus line and keeps checking. A failed
read, or a `null` commit, is "not yet", never a confirmation.

**Where the ticket goes after the merge.** `Live`, unless the ticket's
description carries, on a line of its own, a declaration that another slice
is still to come:

```
Next slice: <what the next slice is>
```

Then the ticket goes back to `Queued` (assignees cleared) for the next build
pass, and the merge record on the ticket says so. `Next slice: none` reads as
no next slice. Prose about slices is deliberately not read: a ticket moves on
a declaration, never on how a paragraph was worded. The build pass that
narrows a description to one slice writes the line
(`mergeDestination` in `relayLane.js`).

**Why (2026-10-13, Spirality):** "merge PR #4" sat four hours on a sliced
ticket, and the session that finally merged it by hand also had to drag the
ticket back to `Queued` for slice 2 by hand.

**Work that is left after the merge gets its own ticket.** When a pull
request leaves steps that can only be done after it merges, by a hand-run
session (moving a web address, a deploy that needs Dane's word), the session
or loop that opens the pull request files those steps as a ticket of their
own, waiting on this one, before the hand-over. `Live` takes a ticket out of
the open view, so steps written only in a doc or on a closed ticket are
forgotten.

**Why (2026-11-10, Spirality):** SP-164, "spirality.alphire.agency shows
StarCaster's small Tasks page: point it at the tracker's own page", went
`Live` when PR #135 merged on 2026-11-09. The move it was for was written in
docs/TRACKER_MVP.md as steps for later, and no ticket held them. The next
day Dane asked why the page had not changed.

On a `Needs your input` ticket, a reply that is exactly a **close phrase**,
matched the same whole-comment way, closes the ticket as `Live`, but only
when it is his answer to a machine-written question card on that ticket.
On a ticket with no card (one parked by `status --no-card`, say), "close it"
is an ordinary reply and goes by the PR's state like any other. The full
list (`CLOSE_PHRASES` in `busRelayPlan.js`):

```
close
close it
close this
close this ticket
close the ticket
close it please
please close it
please close
yes close it
yes, close it
ok close it
ok, close it
closed
```

"done" and "nothing to do" are deliberately **not** close phrases: Dane
writes them after doing what a card asked of him, which means carry on. The
relay reads the ticket's PR state before deciding, but a close phrase that
answers a card is decided before that state is consulted, so it closes the
ticket even when the PR is still open (the PR is left alone and the note
says so) or its state could not be read.

On a **`Ready to launch`** ticket a close phrase is read on the same terms
(his answer to the newest machine card; a `HELD BY HAND` note newer than the
card withholds it; an answer already carrying the done reply is spent), with
one rule more, because that status waits on a merge: the ticket moves to
`Live` only when its work **is merged**. That is its own PR, or, when it has
no PR of its own, the PR it was filed to unstick (the `- PR:` line under
`## The branch` in a catch-up ticket's description). A ticket with no pull
request anywhere (an operational step) moves to `Live` on his close phrase
when the card he answered is a `Your move: Close` card, the review loop's
word that the work is done and read back (SP-375). Otherwise the relay
replies under his word once, saying why (`[bus-relay-close-refused]`), and
leaves the ticket where it is; the same word closes it on the first pass
after the merge. The ticket page's **Close** button, shown when the newest
card's move is `Close`, posts the first close phrase as his reply.

### A project's own pre-merge step (2026-11-09)

A project can add one step of its own to the merge: `preMergeCommand` in its
`spirality.project.json`, a command written as a list (the program, then each
argument as its own string; no shell reads it), for example
`["node", "scripts/apply_migrations.mjs"]`. With no key there is no step, and
the merge is exactly as above.

When it is set, the relay runs it from the repository root once every check
above says merge, and before `gh pr merge`. Its environment carries:

| Variable           | What it holds                              |
|--------------------|--------------------------------------------|
| `LOOP_PR_NUMBER`   | the pull request's number                  |
| `LOOP_PR_URL`      | its address on GitHub                      |
| `LOOP_HEAD_SHA`    | the commit its branch is at, about to merge |
| `LOOP_BASE_BRANCH` | the branch it merges into                  |
| `LOOP_TICKET_ID`   | the ticket Dane said "merge" on            |
| `LOOP_DATABASE_FILES` | the pull request's database files (`.sql` under the project's `sqlPaths`, added or changed), one path per line; empty when none (SP-655) |

**The database check is Spirality's, not the project's (SP-681).** Before
anything else in the merge, for a pull request that has database files (`.sql`
under the project's `sqlPaths`), the relay runs Spirality's own reader
(`lib/productionSql.mjs`, "Which database files have not run on production"),
which reads production's record of what has run and never writes. The
pull request's own files are read at its head commit, and every earlier file
on main counts too. The merge fails closed:

- **A file not on production** (this pull request's, or an earlier one on
  main): nothing merges. The refusal (`database-not-on-production`) opens with:
  "This pull request changes the database, and Spirality's check could not
  confirm the change is on the live database, so it has not merged. Run the
  file below; it merges by itself on a later pass, no second merge needed."
  Then the run block for each missing file, pinned to the head commit (an
  earlier file already on main is linked on main). Dane's word stays unspent:
  each later pass reads production again and merges once the files have run,
  saying nothing new while the same files are missing.
- **The reader could not tell** (a key not fetched, production not answering,
  a reading in a shape it cannot read): nothing merges
  (`database-check-cannot-tell`, transient: the next pass reads again).
- **A database folder and no reader settings** (`productionSql` missing from
  the manifest): nothing merges (`database-settings-missing`, terminal until
  the settings are added). It never merges unchecked.
- **A pull request whose files cannot be read** (`database-files-cannot-read`)
  holds the same way, with a step or without.
- **Production has them all:** the merge goes on, and the `Merged:` note says
  Spirality read production first.

A pull request with no database file is unchanged. `preMergeCommand` stays for
other uses and runs after this check.

**A step may still compare (SP-655).** A project's own step can also read
`LOOP_DATABASE_FILES`, compare the live database with what those files make,
and exit non-zero while it is missing. It never runs SQL itself. When it
fails on a pull request that has database files, the refusal note leads with
the same sentence and run blocks, then the step's own output. Once the file is
run the step exits 0 and the merge happens on the next pass with no second
"merge".

- **Exit 0**: the relay merges, with `--match-head-commit <LOOP_HEAD_SHA>`, so
  a push that lands after the step ran makes GitHub refuse the merge rather
  than merge work the step never saw. The step's last lines of output go in
  the `Merged:` note.
- **Any other exit, a stop by signal, a step that cannot start, or one still
  running at its time limit**: nothing is merged. The relay refuses through the
  ordinary refusal above (`pre-merge-step-failed`), naming the step and its
  last lines of output, and Dane's word stays unspent: each later pass runs
  the step again and merges once it passes, saying nothing new while it fails
  the same way. "The same way" means the same command failing the same way
  (the same exit code, signal, time-out or start failure); the output is
  quoted in the note but never compared, so a timestamp in it does not make
  a fresh refusal every pass. A step that ran and failed may have made changes
  of its own, and the note says so. Because it can run again, a step must be
  safe to run twice.
- **Its time limit** is 10 minutes or what is left of the relay's pass,
  whichever is shorter (SP-483). The relay's pass has its own limit
  (`scripts/run_relay.sh`: 480 seconds, less when the project lists
  application checks), and a step still running when that limit came would
  be killed with the whole pass: no refusal, no note, and every later ticket
  in the pass skipped. So the runner tells the relay its budget, a minute of
  it is kept back for writing the refusal and finishing the pass, and the
  step gets the rest. The refusal note names the limit the step had. With
  under 90 seconds of the pass left (the minute kept back plus 30 seconds
  for the step), the step does not start: nothing is written, nothing
  merges, his word stays unspent, and the relay's log says the next pass
  will try. Run by hand, with no budget given, the step has its 10 minutes.
- A dry run (`relay --dry-run`) says it would run the step, and runs nothing.

Nothing runs after the merge, and nothing in Spirality knows what a project's
step does.

**Why (2026-11-09, SP-185):** before WaveCenter moved onto this loop, its own
merge lane applied a pull request's database change to the live database from
the exact commit about to merge, and merged nothing if that failed. The relay
had no place for it (WaveCenter's WC-164 waits on this).

### The auto-merge lanes (an extension a project switches on)

Which lanes a project runs is `autoMergeLanes` in its config, and only the
operator decides it. StarCaster runs A and B. **Spirality runs Lane A only**
(SP-536, Dane's choice A on 2026-12-07): tests and documents merge
themselves; `scripts/`, `lib/` and `tracker/` code waits for his word. On top
of the shared governance list, Spirality's `governancePaths` keeps
`commands/` (its slash commands), `docs/LOOP_CONTRACT.md` and
`scripts/onboard/templates/` (the rules a new project is given) out of the
lane. WaveCenter runs none.

**What is texted to the operator (SP-536).** A bus post starting `ALARM:` is
texted to the project's alert phone. In every project with lanes, the lane's
latch notice, its daily "still latched off" reminder, an unconfirmed merge and
a daily digest that reports at least one merge start that way. A "none" digest
does not. A merge digest is not counted as a loud lane by the release step.

A relay with lanes merges some `Ready to launch` tickets **with no word from
Dane** (`autoMergeLane.js`). This is a standing policy, not a per-ticket
word: Lane A was ratified with his rulings on 2026-08-24, and Lane B was
added on 2026-09-04 after a night of work on the pipeline's own tooling,
which Lane A did not cover, went seven hours with no merge while he slept:

- **Governance first, in both lanes.** A PR that touches any governance path
  is refused outright, whatever else it holds: `.github/`, `.claude/`,
  skills, any `CLAUDE.md`, `docs/DOCTRINE.md`, `docs/UI_DOCTRINE.md`, `docs/LOOP_ENGINEERING.md`,
  `scripts/check_*`, `scripts/install_*`, `scripts/git-hooks/`, and the
  merge machinery itself with its tests. A machine may never auto-merge a
  change to the rules that govern machines. Since SP-199 the list has two
  halves: the floor every project shares, in `lib/autoMergeLane.js`
  (instruction files, CI and agent configuration, the check, install, hook
  and shell families, and this package's own merge, claim, review and
  tracker-door modules), and the project's own `governancePaths`. StarCaster's
  own entries (`server.js`, `docs/DOCTRINE.md`, its ClickUp client, its ship
  step and the rest) are `lib/fixtures/starcasterGovernancePaths.json`, which
  SP-25 writes into its settings; a test proves the two halves together block
  everything StarCaster's own list blocked. `lib/mergeMachineryGovernance.test.js`
  fails the build if a file that can merge, or that the merge step imports, is
  one a lane would carry.
- **Lane A:** every file the PR changes is a test, a file under `docs/`, or a
  Markdown document.
- **Lane B:** every file is either Lane A material or a script under
  `scripts/` ending `.js`, `.mjs`, `.cjs`, `.ts` or `.json`. Shell scripts
  (`.sh`) and files with no extension do not count. A PR may mix the two
  kinds; it runs in the widest lane any one of its files needs.

So "every file is a test, a document or a script" is necessary, not
sufficient: the governance check comes first.

The relay announces the ticket, waits a **one-hour** window, and merges
unless Dane comments in that hour. A comment cancels unless its author is a
machine actor, so anything his actor wrote, whatever it quotes, is always
read as his objection. Nothing else is loosened: the PASS
verdict and every PR check in the list above are still required. It is
capped per hour and per day, turns itself off on trouble, and can be stopped
with a switch phrase on any ticket or the bus.

**The shared relay runs the lanes (SP-202, SP-203).** `npm run clickup --
relay` reads the project config's `autoMergeLanes`; with `[]` it reads and
writes nothing more than before. With lanes listed it runs
`lib/relayAutoMerge.js` after the merge-phrase and hand-back steps, on every
`Ready to launch` ticket that pass did not merge or close:

- It announces an eligible ticket, and the hour runs from the tracker's own
  time for that comment.
- A comment from Dane in the hour cancels it; a comment by a machine actor
  does not.
- At the end of the hour it reads the PR from GitHub and asks the same gate
  a merge phrase does (`githubGate`): a PASS verdict on file and no newer
  send-back, an open PR, green checks, current with main, no conflict.
  Checks still running: it waits and says nothing. Red, conflicting, closed
  or a draft: it cancels, and the ticket waits on his merge phrase as
  before. Behind main: it catches the branch up through GitHub and a later
  pass merges it once the checks re-run green.
- Anything that moves main (the catch-up or the merge) first takes the
  **merge window** (`lib/mergeWindowLease.js`, kept in
  `merge-window-lease.json` in the repository's git folder): one PR at a
  time per repository, so two lane merges cannot reset each other's checks.
  Another PR in the window means wait; an unreadable window means no merge.
  The window is freed when its PR merges, closes, is refused or is
  cancelled, and after 45 minutes at most.
- The merge is the phrase merge's own steps in the door: the project's
  pre-merge step if it has one, `gh pr merge --squash` pinned to the commit,
  and only a PR GitHub reads back as `MERGED` counts. Then one merge note on
  the ticket, the move to `Live` (or `Queued` for a `Next slice:` line), read
  back, the `MAIN MOVED:` notes, and one line on the bus.
- **A merge that ran and cannot be confirmed turns every lane off** there
  and then, says so on the bus, and stays off until "resume auto-merging".
- **Auto-merge turns itself off only for its own red build (SP-832).** Each
  lane merge keeps its merge commit in the ledger, and the relay reads the
  build of that commit on main, never the newest build. Finished and green is
  recorded and never read again; finished and red turns every lane off,
  names the pull request and posts one alarm; still running, no run yet or
  cancelled is no verdict and is asked again. Every merge in the ledger is
  checked, so a later merge cannot hide an earlier one's red build. An entry
  with no recorded merge commit and no verdict that is older than Dane's
  newest "resume auto-merging" was written before this rule and is already
  answered, so the resume sticks; an entry that has a commit is still read
  after a resume. A red build is reported first, even when something else
  went unchecked in the same pass. An unreadable build or merge commit goes
  under "could not fully verify".
- **Main red from another change holds the pass.** While the newest finished
  build on main is red and is not an auto-merged change's own (a commit
  whose red build was already answered), no lane merges. A commit counts as
  finished only when every one of its runs has; a pull request's run does not
  count. The log names the commit; nothing is latched or alarmed, and the
  next pass with a green main carries on by itself, with nothing for Dane to
  type. A pass that holds also frees the merge window if one of this lane's
  own tickets took it, so a long hold never reads as a stuck merge. The
  24-hour limit on an announcement is a safety rule and stays: one announced
  more than a day before main is green again is cancelled, not merged.
- The stop and resume phrases are read from the bus (`busProject`) and from
  every ticket the relay read that pass (`Ready to launch` and `Needs your
  input`); a stop is kept in the ledger. An unreadable bus or ledger, or a
  project with no bus, counts as stopped.
- The ledger (`auto-merge-ledger.json` in the repository's git folder,
  never committed) records each merge the moment it lands, for the hourly
  and daily caps and the daily digest on the bus. An unverified pass or a red
  main after a lane merge disables the lanes and says so on the bus.
- A config with lanes but no `governancePaths` list runs no lane.
- An announcement posted while the lane only rehearsed (SP-202) said nothing
  would merge, so it still ends in one "would merge" note
  (`[auto-merge-rehearsal]`), never a merge.

StarCaster stays on its own relay until SP-25 switches it over.

## "Is this waiting on Dane?" — the three verdicts

No agent tells Dane something is waiting on him without running
`npm run clickup -- waiting --task <id>` first. It decides from four live
facts and nothing else: the status, whether Dane is assigned, whether the
newest comment is his (by the rule in "Who is talking"), and, in his two
statuses, the live state on GitHub of the ticket's recorded pull request.

The checks run in this order, and the first that applies decides:

| Order | Verdict | Exit code | When |
|---|---|---|---|
| 1 | **CANNOT TELL** | 1 | The ticket could not be read, it has no readable status, or its assignees or its comments could not be read. A failed read decides before anything else, even if Dane's comment would have been newest. |
| 2 | **NOT waiting on Dane** | 0 | His own comment is the newest word on it: a machine owes the next move, whatever the status says. In `Needs your input` a teammate's comment as the newest word counts the same when it is the answer the relay acts on: it answers a question card, and no answer after that card was already acted on (SP-302). |
| 3 | **NOT waiting on Dane** | 0 | The status is a machine status. |
| 4 | **NOT waiting on Dane** | 0 | It is `Ready to launch` and its pull request is already merged or closed: a machine owes the move to Live (or the next move), not Dane. |
| 5 | **WAITING ON DANE** | 3 | The status is one of his two, he is assigned, and the newest comment is not his. |
| 6 | **CANNOT TELL** | 1 | It is in his status but not assigned to him (a half-finished handoff). |

CANNOT TELL is never treated as either of the others.

A pull request whose state GitHub did not give back is never counted as
merged: the verdict is what it would have been without it, and the reason
says the state could not be checked. In `Needs your input` the pull
request's state is only reported, never decisive: a question there is still
his to answer, even about a closed pull request.

Run with no ticket, it checks every open ticket in two lists, the Loop
Queue and StarCaster's Agent Response list, and says how many it checked
and how many it could not decide, so "nothing is waiting" and "I could only
read four of them" never look the same.

**Why (2026-08-23):** twice in one evening an agent told Dane something was
waiting on him when it was not, once reading a terminal buffer and once a
stale memory of the list, and he acted on it both times. His words: "The
issue is making assumptions and stating them with confidence. It has come up
many times."

## A check's health report

A project's own watchdog may say how one check is, for the tracker's
Reporting page (Overall Health):

```bash
npm run clickup -- health-report --check "<Name>" --state ok|warn|alarm --every <minutes> [--note "<one line>"]
```

`ok` is Green, `warn` Amber, `alarm` Red. `--every` is how often the check
reports: unrenewed for more than twice that, it shows Cannot Tell, never its
last colour. So report every pass, the good ones too. Exit 0 saved and read
back, 2 refused (nothing saved), 1 not saved. Only a loop sign-in may report.
It is not an alarm: the watchdog keeps its own `ALARM:` posts.

**One name is reserved: `Production SQL`.** A project reports its database
changes that reached `main` but have not run on production under this name:
`alarm` (with the files in `--note`) while any wait, `ok` only when a read of
production found nothing missing. The tracker then shows a red banner on every
page and counts the project once in "waiting on you" (the bell, the tab title,
the favicon and the Waiting on You list), with no ticket changing status. The
banner stays through a stale report that last said `alarm` (it says the check
stopped reporting); a `warn` ("could not read production") keeps it too; only a
fresh `ok` clears it. While it is not cleared the tracker also texts the
project's alert phone once each morning, from 8 AM Mountain, first line
`🔴 PRODUCTION` (`tracker/productionSqlText.mjs`). The name is the constant
`PRODUCTION_SQL_CHECK` in `lib/healthReport.mjs`, and nowhere else.

**Spirality writes this report itself (SP-684).** A project runs no job for
it. Each relay pass, for every project whose manifest names a database folder,
`scripts/production_sql_report.mjs` (the step is `scripts/lib/relay_production_sql.sh`)
reads production with the reader below and says it through the `health-report`
door under the relay's own sign-in: `alarm` naming the waiting files (the
count when they do not all fit in the note's 300 characters), `ok` only after
a read that found none, `warn` ("could not read production: <reason>") when it
could not tell. A project with no database folder has its old report removed
(`health-report --check "Production SQL" --clear`, read back as gone; no `ok`
is sent, since production was not read). A manifest that cannot be read, and a
database folder with no reader settings, clear nothing. `--every` is
the relay's own wake time, so a stopped relay shows Cannot Tell. The step has
its own limit (`RELAY_PRODUCTION_SQL_LIMIT_SECONDS`, 90 seconds; in practice
two key reads and one web call), a failed save is one `production-sql: FAILED`
line, and it never changes the pass's verdict.

## Which database files have not run on production (SP-682)

Spirality, not each project, answers "which of this project's database files
have not run on production?" (`lib/productionSql.mjs`; by hand,
`node scripts/production_sql_check.mjs --project <folder>`). It only reads.
The project's manifest supplies names, never code or secrets: `sqlPaths` (the
folders), and `productionSql` (`docs/PROJECT_MANIFEST.md`: how production
records what has run, and the Doppler key names of the database access token
and project reference). Read through Supabase's management web interface with
plain `fetch`, so no database package is installed.

The answer is one of four states, and a failure to read is never `ok`:

- `ok`: production was read and every file's version is in its history.
- `missing`: the files whose version is not in the history, oldest first.
- `cannot-tell`: with the reason (no reader settings, a key not fetched, a
  connection or read that failed). A project with a database folder and no
  `productionSql` is this.
- `none`: the project names no database folder, so there is nothing to check.

A secret value is never in the answer, an error or a log line.

**Two kinds of project (SP-683).** The manifest's `productionSql.history` says
which:

- `supabase-migrations`: numbered migration files, each recorded in
  production's migration history. `missing` lists the files not recorded.
- `plain-files`: hand-run `.sql` files with no history. Spirality reads
  production's tables and columns once and checks every table a file creates
  and every column it adds (`lib/unappliedSql.js`, moved from the project that
  first wrote it), following renames and drops across all the files. Its three
  verdicts map onto the four states: OK is `ok`, UNAPPLIED is `missing` (with
  `missingObjects` saying what production lacks), CANNOT TELL is `cannot-tell`,
  and a read that sees no tables at all is `cannot-tell`, never a pass. A file
  the project has deliberately not run goes in the manifest's `explained`
  (file path to reason): it is not counted, and is still listed as `excused`
  with its reason. It cannot see indexes, policies, functions, triggers,
  constraints or data changes; a green answer means every declared table and
  column exists, not that every line ran.

## How a project adopts this contract

1. In the project's own `docs/LOOP_ENGINEERING.md`, replace the sections that
   restate statuses, owners, markers, the card, merge phrases and the
   `waiting` verdicts with one link to this file, pinned to the Spirality
   release the project depends on.
2. Keep in the project's docs only what is genuinely that project's: its ids,
   its gates, its deploy story, and any project-only lane (StarCaster's
   auto-merge lanes, for example), each saying which rule of this contract it
   extends.
3. If the project's code does something this contract does not say, that is
   a ticket in Spirality's Loop Queue: either the contract grows, or the
   project's behaviour changes. Never a silent local edit.

## Known differences today (2026-10-11)

Written down so nobody mistakes them for the contract:

- **Board order differs per list.** The order in "The eight statuses" is
  the code's display order (`STAGE_ORDER`). Read from ClickUp's API on
  2026-10-11, before the queues moved to the tracker, the three ClickUp
  lists then live had the same seven statuses and no others, in these
  orders:
  - Spirality: `Queued`, `Rework`, `Building`, `In review`,
    `Needs your input`, `Ready to launch`, `Live`
  - WaveCenter: `Queued`, `Building`, `Rework`, `In review`,
    `Needs your input`, `Ready to launch`, `Live`
  - StarCaster: `Queued`, `Building`, `Rework`, `In review`,
    `Ready to launch`, `Needs your input`, `Live`

  In all three `Queued` is first because it is the open-type status, which
  ClickUp puts first, and `Live` is the closed-type status at the end. The order
  on the board changes nothing the machine does: claim order comes from
  `queue --claimable`, not from the board.
- **WaveCenter has no relay.** There a merge phrase or a reply is acted on
  only when a session next looks. **Spirality's relay merges on a merge
  phrase** and moves a `Needs your input` ticket on his reply to its card
  (`npm run clickup -- relay`). It has no party line, so his answer on the
  ticket counts as delivered by being written there; and for the same
  reason it has no "first time relayed" marker, so a ticket with **no**
  machine-written card is reported and left where it is, where StarCaster's
  bus-relay would move it on a fresh reply. On every project nothing merges
  without Dane's word.
- **Spirality's relay files the conflict ticket but checks nothing locally.** On a conflict it files the `Queued` catch-up
  ticket and records it (`CONFLICT TICKET FILED: PR #<n>`) on the waiting
  ticket, as above. That record counts as "on file" only while its ticket
  is in `Queued`, `Rework`, `Building` or `In review`: once the catch-up has
  left those (it landed in `Ready to launch` or `Live`, or is parked on
  Dane), a fresh conflict on the same PR files a new catch-up ticket and the
  record says the first one landed but `main` moved again. A catch-up ticket
  that cannot be read is reported as unchecked, never as on file. It runs
  no `git merge-tree` cross-check, so every
  hand-off reads "no local check was attempted" and the ticket asks its
  builder to find out first. A stalled hand-off is announced on the bus
  (Spirality's own queue since SP-359), at most once a day; a filing that fails
  is retried on the next pass.
- **Any reply to an intake card queues the ticket.** The relay does not
  read what Dane said on a ticket `loop-intake` handed over: "go", "change
  the title" and an answer to a question all move it to `Queued` (no PR, so
  the hand-back's `Queued` row), and the builder reads his comment there. An
  answer to an intake *question* therefore queues a ticket whose description
  is still his raw request, and the build loop's own "too vague to build,
  `ask`" rule is what stops it. If that costs something, it is its own
  ticket.
- **`Requested` exists only in the tracker.** The ClickUp Loop Queue
  lists, kept read-only since the move, never carried it, and a project
  still on ClickUp has none, so a request filed from a page can only be a
  tracker ticket.
- **Only StarCaster and Spirality have auto-merge lanes**, and Spirality
  only Lane A. See "The auto-merge lanes" above.
