# Leaving ClickUp: the tracker MVP

Proposed and decided 2026-10-26. Dane agreed to every recommendation under
"Decisions" below; the build tickets are in the Spirality Loop Queue under
the `tracker` tag.

## The idea in one paragraph

Spirality uses ClickUp as a shared notebook between Dane and the loops: a
list of tickets, each with a status, a description and a comment thread. We
use a small part of what ClickUp does, and a large share of the loop's code
exists to work around the way ClickUp behaves (who wrote a comment, two
passes racing, text it deletes, limits it imposes). This document lists
exactly what the loop asks of ClickUp today, then designs the smallest
tracker of our own that does those things and nothing more. Everything else
is built out from that core later, one ticket at a time.

## What ClickUp does for us today

Taken from `scripts/clickup.mjs` (every API call it makes), the package
modules in `lib/`, the three skills and `docs/LOOP_CONTRACT.md`.

### Things the loop reads and writes

| What | How we use it | Where |
|---|---|---|
| **Lists** | One Loop Queue per project. Workspace and space ids exist only to find the list. | `spirality.project.json`, `lists` |
| **Tickets** | Name, description (Markdown), created and updated dates, a link we put in PR bodies. | `queue`, `get`, `task`, `describe` |
| **Status** | Exactly the seven in the contract. `Live` must be a "closed" status so finished work leaves the open view. | `claim`, `status`, `ask`, `relay` |
| **Priority** | Four levels, used only to order `Queued` tickets. | `priority`, `claimOrder` |
| **Tags** | `wont-do`, `deferred`, epic names. Nothing in code acts on them. | `tag` |
| **Assignee** | Only ever Dane or nobody. It is the hand-off signal, not a work assignment. | `status`, `ask` |
| **Comments** | The whole trail: `PR opened:`, `REVIEW:` verdicts, operator cards, Dane's answers and merge words. | `comment`, `comments`, every reader in `lib/` |
| **Threaded replies** | The relay replies on Dane's comment with a `[merge-on-comment]` marker so it never acts twice on one word. | `relay` |
| **Loop note** | One short text field (255 characters) saying what is happening now. | `lib/loopNote.js` |
| **Who wrote it** | Each comment carries a user id. | `waitingOnOperator`, `mergeOnComment` |
| **The token's own user** | `whoami` checks the token and shows whose seat it is (Dane's, which is why every comment carries the machine stamp). | `whoami` |

### Things Dane uses as a person

- **"Assigned to me"**, across every project: his one view of what waits on
  him.
- **Notifications**, so he hears about a handed-over ticket without
  looking.
- **A comment box** to answer a card or type "merge".
- **A board** to see the shape of a queue at a glance.

### Things we do not use

Subtasks, due dates, time tracking, checklists, attachments, ClickUp Docs,
custom views, automations, webhooks (the relay polls every 10 minutes),
@-mentions, multiple people, permissions. StarCaster also uses a second list
("Agent Response", called the bus) as an alarm channel; Spirality does not.

## What ClickUp costs us

Each of these is a rule in the contract, written after an incident, that
exists only because of how ClickUp works. A tracker of our own removes the
cause, not just the symptom.

| Workaround today | Why it exists | In our own tracker |
|---|---|---|
| The `[machine]` stamp on every comment, and the rules for reading it | Every loop posts under Dane's token, so the user id cannot tell Dane from a machine (2026-09-01) | Each loop has its own identity. The author is a fact, not a guess. |
| Check-then-write claims, `--if-status` on every move, one build loop per project | ClickUp cannot change a status only if it is still what we read (2026-08-22, two reviews racing) | A move names the status it expects and the store refuses atomically. Two passes can never both win. |
| "No blockquotes" in cards, read-back of Dane's words | ClickUp silently deletes quoted lines on save | Text is stored as written. |
| Stripping code fences and bold from merge phrases | ClickUp's editor reformats what Dane types (2026-09-01, 2026-09-06) | Our reply box sends plain text. The normaliser stays as a safety net. |
| The Loop note refusing writes | The workspace ran out of "custom field usages" | A plain column. |
| Comment paging, rate-limit handling, timeouts | API limits, and the claude.ai connector's shared budget | Local reads, no third-party limit. |

None of the contract's *decisions* change: the seven statuses, who owns
which, the card, the markers, the merge phrases, the waiting verdicts. Only
the place they are stored moves.

## The MVP

### What it is

A small program, plain Node with no outside packages, that keeps tickets and
comments in one SQLite database file (SQLite is a database that lives in a
single file; Node 22, which we already run, has it built in as
`node:sqlite`. On Node 22.23 it loads without a flag but prints
"ExperimentalWarning: SQLite is an experimental feature" once per run; the
store ticket should expect that line). It offers:

1. **An HTTP API** (a set of web addresses the loops call) that the door
   uses instead of ClickUp's.
2. **A web page for Dane** to see and work the tickets, built for his
   desktop browser (where he works today; a phone layout comes later).

### The data

Five tables hold the work; two more hold people's sign-ins.

```
projects  slug, name, prefix, operator actor,  -- replaces workspace + space + list
          url, logo, owner (a person), repo (GitHub owner/name)
actors    id, kind (human|machine), name, token hash,
          email, password hash                   -- people only
tickets   id, project, name, description, status, priority, tags,
          assignee, loop_note, created_at, updated_at, version
comments  id, ticket, parent (for replies), author, body, created_at
events    id, ticket, actor, what changed, from, to, at   -- written by the store, never by callers
```

```
sessions       token hash, actor, created_at, expires_at   -- a person signed in, 30 days
account_links  token hash, purpose (setup|invite|reset), email, actor,
               made_by, created_at, expires_at, used_at   -- single-use emailed links
```

- **Tickets are never deleted, except an unstarted one.** A ticket in
  `Requested` or `Queued` can be deleted by `DELETE /tickets/:id`; one in any
  other status is refused. The status check and the delete are one
  transaction, so a loop claiming the ticket at that moment either wins (the
  delete is refused) or loses (the claim finds no ticket). A deleted ticket
  is gone, with its comments and events; an imported one keeps its
  `imported_ids` rows, so a re-run of the importer cannot file it again.
- **Comments are append-only.** Nothing edits or deletes one, so the trail
  the loop reads can never shift under it. A comment is deleted only with
  its ticket, by the call above.
- **A ticket can move to another project, everything on it with it.**
  `npm run clickup -- move --task <id> --to <project slug>` gives it that
  project's next id and keeps its name, description, status, priority, tags,
  assignee, type, comments (authors and times), history, files, seen marks
  and pull request files. Its place in the old queue and its topics (a topic
  belongs to one project) stay behind, and the command names any topic it
  dropped; a tag the new project lacks is made there first. The move is one
  transaction, so it happens whole or not at all. The old id is kept in
  `moved_ids`, so `<tracker>/t/<old id>`, an alarm text naming it and a
  `Waits on:` line still reach the ticket, through any later move too, and
  the old number is never given out again. The history gets one `moved`
  event (old id to new). The door reads the ticket before and after: it
  prints `<old id>\t<new id>` and "verified by reading it back", and exits 1
  when the comment count differs or the old id does not open it, 2 when the
  move is refused (the same project, an unknown one, or someone who cannot
  change tickets in both: a loop always can; a person must see both
  projects and have a role that changes tickets), with nothing moved.
- **`version`** goes up by one on every change to a ticket. A write may say
  "only if the version (or status) is still X", and is refused if not. This
  is the atomic claim.
- **`events`** is the history: every move, with who made it and when. It
  makes "every write is read back" cheap, and it is the audit trail ClickUp
  never gave us.
- Ticket ids are short and readable (`SP-42`), and a ticket's address is
  `<tracker>/t/SP-42`.
- A project's **owner** is a person (a `human` actor), separate from its
  **operator**, who the loops hand tickets to. Its **url** (web address) and
  **logo** (an image's web address) are http(s) addresses or empty. Its
  **repo** is its GitHub repository, `owner/name` or empty; a pasted
  `https://github.com/owner/name` is saved as `owner/name`. No loop reads it
  yet: the loops still take the repository from the project config. A
  database made before these four existed gains them, empty, on start-up.
- **People sign in with an email and a password** (invite only; Dane's
  decisions of 2026-11-01). The email is unique whatever its case and kept
  lower-case. A password is at least 12 characters and is stored only as a
  salted scrypt hash (scrypt: a deliberately slow scramble built into Node,
  so a stolen database file cannot be turned back into passwords quickly). A
  machine never holds an email, a password or a session; the loops keep
  their tokens.
- **A session** is one signed-in browser: it lasts 30 days, and signing out
  ends it. Only its token's hash is stored, like a loop's token.
- **An account link** is a single-use emailed link: `setup` gives an
  existing person (Dane's own actor, so his history stays his) an email and
  a password; `invite` makes a new person; `reset` sets a forgotten
  password and ends every session that person had. Setup and invite links
  last 7 days, a reset link 1 hour. A used, expired or unknown link is
  refused, each with its own reason. A database made before these existed
  gains the columns and tables, empty, on start-up; no existing row changes.
- **An attachment** is a file kept on a ticket (SP-140): its name, type,
  size, the file's bytes themselves, who added it and when, in the
  `attachments` table. Keeping the bytes inside the database means the
  nightly backup already holds them, with no second folder to copy. Each is
  1 byte to 10 MB. Its bytes are never edited. Its name can be changed and
  it can be removed on its own, from the Docs page (SP-177); each writes an
  `attachment` event in the ticket's history naming who did it (from the old
  name to the new one, or to nothing for a removal), so a removed file is
  still on record by name. A removal cannot be undone except from the
  nightly backup. It also goes with its ticket, when an unstarted ticket is
  deleted. A database made before this
  gains the table, empty, on start-up. The loops read them through the door
  (SP-142): `npm run clickup -- get` prints one `attachments:` line per file,
  and `npm run clickup -- attachments --task <id> --to <folder>` saves each
  one, checked against its size.
- **A context document** is a file kept on a project, not on one ticket
  (SP-176): a brief, notes, a reference file that belongs to the project as
  a whole. The same name, type, size, bytes, adder and time, the same 10 MB
  limit and refusals as an attachment, in the `project_docs` table, so the
  nightly backup (a copy of the whole database) holds them with no change to
  `tracker/backup.mjs`. It is never edited; it is removed one at a time, and
  a project that still holds any is not deleted (409 `has-docs`). The lanes
  read them (SP-501): `npm run clickup -- context-docs` lists them, and
  `context-docs --to <folder>` saves each, checked against its size; intake,
  build and review run it before they start.
- **A topic** is a key aspect of one project (SP-243): its features,
  mostly, but also its constituents or challenges. In Dane's words, "when
  there is a parent feature with a series of children, there is a topic."
  Each topic belongs to exactly one project, and a project has many: a name
  (required), a description, who made it and when, in the `topics` table.
  The **Topics** page (`/topics`, in the top menu after Tasks) lists the
  picked project's topics, newest first (Name, Description, Created By,
  Created), and has a **Create Topic** form (with **All Projects** picked, which
  the dropdown offers first, it lists every visible project's topics and tags
  together with a sortable **Project** column, and each add form asks which
  project; SP-789); each row has **Edit** (its Name
  and Description) and **Delete**, which asks first, naming how many tasks
  carry it (`tracker/web/page-topics.mjs`, SP-308). Behind it, `GET` and
  `POST /projects/<slug>/topics` list and make them, and `PATCH` and
  `DELETE /projects/<slug>/topics/<n>` change and delete one, all behind the
  same project check as the Docs page; a topic of another project is
  `unknown-topic`. A delete takes the topic off every ticket carrying it,
  each with a `topics` event, and names those tickets (`removeTopic` in
  `tracker/store.mjs`). Tickets carry topics, many to many, in the
  `ticket_topics` table: a ticket's `topics` field is the whole new list of
  topic ids, saved with the same version guard as any other field and one
  `topics` event naming the ids before and after, and a topic of another
  project is refused (`bad-topic`). On the Tasks page each ticket's topics
  show as chips on the List, which adds them (Add Topic)
  and removes them (a chip's ×) (`tracker/web/page-tasks.mjs`, SP-247). The
  ticket's own page shows and changes them too: Change This Ticket has a
  Topics row of chips, each × removing one, and an Add a Topic dropdown of
  the project's other topics, saved the same way (`tracker/web/page-ticket.mjs`,
  SP-433). The Tasks page's Topic picker does not filter the page: the
  topic chosen goes into a search as its Topic filter, and the search page
  has a Topic filter of its own. Not built yet: linking topics to each other
  (there is no column or table for it). A deleted project's topics go with it.
- **Roles and permissions** (SP-143): every person has one of five roles,
  **admin**, **editor**, **contributor**, **reviewer** and **viewer**, each
  with a plain-words description, and each role a set of permissions. The
  model is WaveCenter's (its `docs/DATA_MODEL.md`, "Roles and permissions");
  the tables are the tracker's own. `roles` holds the five; `permissions`
  holds what a role may be allowed to do, starting with `user.read`,
  `user.edit`, `ticket.read`, `ticket.create`, `ticket.edit` and
  `ticket.delete`, so a new permission is a new row; `role_permissions` says
  which role has which (admin all six; editor all but `user.edit`;
  contributor reads users and reads, adds and changes tickets; reviewer and
  viewer read); `user_roles` is each person's role, with the admin who set it
  and when. The first three are written from `ROLES` and `PERMISSIONS` in
  `tracker/store.mjs` on every start-up. A person with no `user_roles` row is
  a **contributor**; a machine has no role. While nobody is an admin (a
  database from before roles, or a new one whose first project has just been
  made), every person who is a project's operator is made admin, so nobody is
  locked out. A role changes only through `setRole`, which refuses anyone who
  is not an admin and a change that would leave the tracker with no admin,
  checked in the same transaction as the write. **Three permissions are
  enforced so far: `ticket.delete` on deleting a ticket, `ticket.edit`
  on every write that changes a ticket or a project's tickets, and
  `ticket.create` on filing a ticket.** `POST /projects/<slug>/tickets`
  from a person whose role lacks `ticket.create` (a reviewer or viewer)
  answers 403 `cannot-file`, naming them, their role and the project, and
  nothing is filed; a contributor, editor or admin who sees the project
  files as before, and a loop's sign-in always may (`canCreateTickets` in
  `tracker/store.mjs`). A ticket filed by any person but the project's
  operator lands in `Requested` whatever status it names, so nobody else's
  text reaches the build lane without intake and the operator's go; the
  operator and a loop still choose the status. `DELETE
  /tickets/<id>` from a person whose role lacks it (a contributor, reviewer
  or viewer, so anyone with no role row) answers 403 `cannot-delete`, naming
  their role and the ticket, and the ticket is left exactly as it was; an
  admin or editor deletes as before (an unknown ticket is still 404 and a
  started one still 409 `not-deletable`), and a loop's sign-in always may
  (`canDeleteTickets` in `tracker/store.mjs`). `PATCH /tickets/<id>` from a
  person whose role lacks `ticket.edit` (a reviewer or viewer) answers 403
  `cannot-edit`, naming them, their role, the ticket and its project, and
  the ticket is left exactly as it was, with no version bump; a person who
  is not on the ticket's project (and not an admin) never gets that far,
  since the ticket answers 404 to them (see membership, below). A
  contributor or editor on the project, and any admin, edits as before (an
  unknown ticket is still 404, a stale `ifVersion` still 409 `moved`), and
  a loop's sign-in always may (`canChangeTickets` in `tracker/store.mjs`,
  the same check moving a ticket to another project uses). The other routes
  that change a ticket or a project's tickets make the same check before
  they write and give the same 403 `cannot-edit` (the ticket is named
  when there is one): posting a comment, the queue order, uploading,
  renaming and removing a file, making, renaming and deleting a tag or
  a topic, uploading and removing a project's context document, recording,
  changing and removing an API usage row, and copying a ticket (checked on
  the project the copy goes into). So a reviewer or viewer can read all of
  these but no longer comment. Reading them is open to anyone who sees the
  project, as before. The seen mark makes no such check, on purpose: it
  records only the caller's own reading, so anyone who can see the ticket
  may mark it seen. The pipeline controls need both checks: a setting is
  changed only by the project's operator, signed in as a person (403
  `not-operator` otherwise), who also has edit permission on the project
  (403 `cannot-edit`); the project's own lanes are sent by a loop sign-in
  or the operator, with edit permission on the project too; and naming,
  rolling back or moving to the newest release (`PUT /releases/<slug>`,
  `POST /releases/<slug>/back`, `POST /releases/<slug>/newest`) is done
  by the operator or a loop, with edit permission on the project as well.
  The rest of the permissions are still recorded only; later tickets make
  them count.
- **Project members** (SP-144): `project_members` holds one row per project
  and person, with who added them (`added_by`, empty when the tracker did it
  itself) and when, the shape of StarCaster's `app_project_memberships`
  (its `docs/SQL/projects_multitenancy_setup.sql`), without its per-project
  role. When the table is first made, every person becomes a member of every
  project, so nobody loses anything. A project's owner and operator, when a
  person, are always members: made so on every start-up, when the project is
  made (with whoever made it) and when a new owner is named, and
  `removeMember` refuses to take them off (`required-member`). A machine is
  never a member. Only an admin adds or removes a member (`addMember`,
  `removeMember`), checked in the same transaction as the write. Someone
  invited after this is a member of nothing until an admin adds them.
  **Membership is strict** (SP-145), as StarCaster's is: a person who is not
  an admin sees and works on only the projects they are a member of
  (`projectsVisibleTo`). The Projects and Tasks pages, Waiting on you,
  search, reporting, the Add Task box (and its "did you mean" guess), Copy
  to another project and each person's projects on the Users page list only
  those. Any other project, or a ticket on one, answers 404 with exactly the
  words a project or ticket that does not exist gets, plus
  `yourProjectsOnly: true`, so the answer never says it exists; the page
  shows a plain "You Are Not on This Project" instead. An admin sees every
  project, so Dane is never shut out of one (kept on purpose, SP-197; the
  Users page says "All projects" first in an admin's Projects cell,
  from `seesEveryProject` on `GET /people`), and every machine sign-in (each
  loop, `hand-run`) reads and writes exactly as before: a loop is never
  narrowed. Besides membership, the role permissions enforced are
  `ticket.delete` on deleting a ticket and `ticket.edit` on editing one,
  commenting on it, its files, the queue order, tags and topics (above);
  the other roles' permissions are still recorded only.

### The API

Every call carries the caller's own token (`Authorization: Bearer`, every
loop) or a person's session cookie (the page, once signed in), except the
calls that sign in and out, ask for a reset email, or use an emailed link
(the link is their proof). A cookie never stands for a machine, and a
write made with the cookie must say `content-type: application/json`,
which a plain form on another site cannot send, so another site can never
write as the person signed in (415 `json-only`, nothing written). The
answers are JSON (structured text programs read).

| Call | Does |
|---|---|
| `GET /me` | who this token is |
| `GET /actors/:id` | an actor's id, kind and name (never a token), for showing who wrote a comment |
| `GET /projects/:slug/tickets?status=&open=` | the queue |
| `POST /projects/:slug/tickets` | file a ticket |
| `POST /projects/:slug/tickets/suggest-titles` | for the Add Task box (SP-245): `{ description, title? }` → `{ titles: [five] }`, suggested by `claude -p` on this machine with the `suggest-titles` skill (no tools, 60 seconds, the words on standard input; `TRACKER_CLAUDE` names the command, `claude` on the PATH without it). The same sign-in and project rules as the Add Task box's project check, and only someone who may file a ticket on the project may ask: a reviewer or viewer is 403 `cannot-file` and nothing runs. Writes nothing. One run per person at a time and three on the whole tracker (`TITLE_RUN_CAP`, `titleRunCap` in a test); past either it is 429 `busy` with a plain "try again in a moment", runs nothing and is never queued, and a run frees its place however it ends. An empty description is 400 `no-description` and runs nothing; no `claude` 503 `no-claude`; too slow 504 `too-slow`; anything but five usable titles 502 `bad-answer` |
| `POST /tickets/:id/suggest-titles` | for the star beside a ticket's title on the Task Details page (SP-775): no body → `{ titles: [three] }`, three alternatives to the ticket's name made from its name and description by the same run as the Add Task box's (local model first, then Claude, no tools, 60 seconds), asked for more than three so three can pass the word limit (5 to 10 words first, then 11), none equal to the current name. Writes nothing: the rename is `PATCH /tickets/:id` with `name` and `ifVersion`. Needs ticket.edit on the ticket's project, else 403 `cannot-edit` and nothing runs (the thread's `canEdit` says whether the page draws the star). Shares the Add Task box's limits and refusals: one run per person, `TITLE_RUN_CAP` in all, 429 `busy`, 503 `no-claude`, 504 `too-slow`, 502 `bad-answer` |
| `GET /title-examples` | the newest 20 renames made by a project's operator, `{ examples: [{ ticket, from, to, at }] }`, newest first, one per ticket, on the projects the caller may see (SP-827). Read from the tickets' history; a rename by a loop or by anyone else is never one. The same list goes, before the description, to every `suggest-titles` run, for the star and the Add Task box; `npm run clickup -- title-examples` prints it for the loops. On the page, the star's box also has a Write My Own Title field, which renames with `PATCH /tickets/:id` as a picked title does |
| `POST /projects/:slug/tickets/check` | for the Add Task box (SP-670): `{ name, description }` → `{ suggest: { slug, name } \| null }`, the project the words fit better. A `claude -p` run with the `check-project` skill (no tools, 20 seconds, the words and each visible project's newest 40 ticket titles on standard input) answers one slug or `here`; no answer, an error, too slow or a project the caller cannot see falls back to the word check (`tracker/projectGuess.mjs`), unchanged. The log says which decided. Writes nothing. |
| `POST /related-tasks` | for the Add Task box's Related Tasks column (SP-778): `{ project?, name?, description?, ticket? }` → `{ basis: 'words' \| 'ticket' \| 'none', rows: [{ id, name, status, project, projectName, reason }] }`, at most seven tasks, most related first, each with one reason (Same series, Mentioned, Same files, Similar words, Same tag, Same topic, Same type, Filed near the same time). Series first (sliced from one request, or joined by a `Waits on:` line either way, followed along the chain; a ticket id in the typed words puts that ticket first); then the picked project (all visible ones when `project` is left out) by a score of shared words, files, tags and topics, with type and time light. Live tasks are included. `basis` `none` (fewer than two counting words typed and no `ticket`) answers no rows and the page keeps the nearest-to-launch order. Plain word matching in `tracker/relatedTasks.mjs`, no AI run; it reads only the projects the caller may see, and a project they are not on is 404. Writes nothing. |
| `GET /tickets/:id` | one ticket with its comments, oldest first |
| `PATCH /tickets/:id` | change name, status, priority, tags, assignee, description or Loop note, with optional `ifStatus` / `ifVersion`; answers 409 ("conflict") and writes nothing if the ticket has moved. A person's token may assign the ticket only to its project's operator or to nobody: anyone else gets 400 `bad-assignee` and nothing is written. A person moving the ticket to another status must be the project's operator or an admin (anyone else gets 403 `cannot-move`), and no person may move it to `needs your input` or `ready to launch`, which only `ask` from a loop sets (403 `operator-status`); either refusal writes nothing from the body |
| `POST /projects/:slug/tickets/order` | put tickets in order in their queue (SP-249): `{ ids: [...] }` gives them places 1, 2, 3 ... in that order, in one write, all or none. Every id must be a ticket of that project, named once; any other is 400 `bad-order` and nothing changes. Each ticket whose place moves writes a `place` event and a version bump, read back; the project's other placed tickets nobody has started (`requested`, `queued`) follow on, n+1, n+2 ..., in the order they had, so no two waiting tickets share a place (an unplaced ticket stays unplaced, and a started ticket not named is not touched: no version bump, no event). A failed read-back answers 500 `write-failed`. Answers `{ project, tickets, changed }`: `changed` names every ticket that moved, named or not. The same sign-in and project rules as `PATCH /tickets/:id`. The order rule everywhere is priority, then place, then oldest (`docs/LOOP_CONTRACT.md`, "The claim order") |
| `DELETE /tickets/:id` | delete a ticket nobody has started (`Requested` or `Queued`) with its comments and events; answers 409 `not-deletable` with its status for any other, 404 for an unknown one; the server log names the ticket and the actor |
| `POST /tickets/:id/comments` | a comment, or a reply when `parent` is given |
| `GET /tickets/:id/events` | the history |
| `GET /waiting` | for Dane's page: tickets in the operator's two statuses across every project, by the loop's own `waiting` verdict for the caller, newest first |
| `GET /pipeline` | for Dane's page: the Pipeline Status pod (SP-168). `{ stages: [{ name, job, logged, running, lastStart, nextDue }] }` for Relay, Build, Review and Intake, read from the ends of this machine's loop logs (`<logDir>/<projectSlug>-<job>.log`, from the project config); times as ISO strings, never a line of log text. A stage with no log or no pass yet answers `logged: false`; 503 `no-pipeline` when the project config was not usable at start. Each stage also says whether it is failing (SP-218): `failing` once its last 3 finished passes all failed (a relay END exit other than 0; a lane's, or a `FAILED:` line in its report), `failedPasses`, `failingSince` and `failingReason` (only "can't reach the internet" or "keeps failing"), which every page shows in its header as "Relay can't reach the internet since 9:00 PM" until the first passing pass. The answer also carries `offline` (SP-717): one entry per project the caller may see whose lanes are paused because every Claude account is out of quota, `{ project, name, stoppedAt, resumesAt, accounts: [{ account, resetsAt }], lane }`, read from that project's stand-down file (`<logDir>/<lane>-standdown`, still to run) and account record (`<logDir>/<lane>-claude-accounts`); names and times only, `[]` when none, and a file that cannot be read lists nothing. Every page draws it as a red full-width Pipeline Offline strip above the content, with the stop and resume times in Mountain time and each account out with its reset time; it has no close button, is redrawn on each read and goes when the pause ends, and while it is up the header leaves out its usage-limit line |
| `GET /in-flight` | for the Console view (SP-221): every ticket in flight (any status but Live) on every project the caller may see, `{ projects: [{ slug, name, prefix, logo }], tickets: [{ id, project, name, status, tags, priority, assignee, updatedAt, stageSince, waitingOnOperator, answerIn, pullRequest, nextChange, hold, waitsFor }] }`, in the contract's stage order then `queue` order. `stageSince` is when it entered its status (`updatedAt` when the history has no such step). `nextChange` is the lane that acts on it from `GET /pipeline`'s answer: Requested to Intake, Queued and Rework to Build, In review to Review, as `{ kind: 'lane', lane, job, running, due }`; Building is `{ kind: 'running', lane, job }`; Needs your input and Ready to launch are `{ kind: 'operator' }`; null when the lane's time cannot be read or the ticket's project is not the one whose loop logs this tracker reads. `waitsFor` (a Queued ticket's unfinished `Waits on:` links, `[{ id, name, status, why }]`, `why` a list of plain sentences, empty when the tickets do not say why; a ticket in a project the caller may not see, or one that cannot be read, is given by id alone) is what the Console's link icons show |
| `GET /tickets/:id/thread` | for Dane's page: the ticket with each comment's author named and machine comments marked, its project's operator by id and name, the Change panel's choices: the store's priorities and the four statuses a person may pick (Requested, Rework, Queued, Live), and its topics (`topics`, `{ id, name }`, alphabetical) with the project's topics to pick from (`projectTopics`) |
| `GET /projects` | for Dane's page: every project with its slug, name, ticket prefix, open count and, only with `?completed=1`, completed count, and the project the New request form starts on |
| `POST /projects` | for Dane's page: add a project (`{ name, slug, prefix, url?, logo?, owner?, repo? }`), answered with its details read back; **An admin's token only**: a machine's gets 403 `people-only`, a person who is not an admin 403 `admin-only`, and nothing is written. A duplicate slug or prefix, a slug that is not small letters, digits and hyphens (or is `new`), an owner who is not a person, an address that is not http(s), or a repo that is not `owner/name` (or its github.com address) gets 400 |
| `PATCH /projects/:slug` | for Dane's page: change a project's name, web address, logo, owner or GitHub repository (`{ name?, url?, logo?, owner?, repo? }`), answered with its details read back; **An admin's token only**: a machine's gets 403 `people-only`, a person who is not an admin 403 `admin-only`, and nothing is written. The slug and ticket prefix never change (every ticket's id and its project link are built from them): naming either gets 400 `not-changeable`; an owner who is not a person, an address that is not http(s) or a repo that is not `owner/name` gets 400; an unknown slug 404 |
| `DELETE /projects/:slug` | for Dane's page: delete a project that has no tickets; **An admin's token only**: a machine's gets 403 `people-only`, a person who is not an admin 403 `admin-only`, and nothing is removed. One with tickets gets 409 `has-tickets` (`"SP has 48 tickets; a project with tickets cannot be deleted"`) and nothing is removed; the count and the delete are one transaction; the server log names the project and the actor |
| `GET /people` | for Dane's page: the tracker's people (humans only), for the owner picker and the Users page. A person's token gets `{ people: [{ id, name, email, role, seesEveryProject, projects: [{ slug, name }], openTasks, lastActive, joined }], invites: [{ id, email, invitedBy: { id, name }, createdAt, expiresAt }], sites: [{ id, name }], roles: [{ name, description, permissions }], permissions: [{ name, description }], canEditRoles }`, the invites being the open ones (unused, unexpired) `sites` the outside sites an invite's link may open on (docs/OUTSIDE_SITE_API.md), and `canEditRoles` true for an admin; `openTasks` counts the person's assigned tickets that are not Live, in the projects the caller may see, `lastActive` is the time of their newest comment or ticket change (null for none; page reads are not recorded) and `joined` when they used their setup or invite link (null when no such record exists), all worked out from stored data (SP-790); a machine's gets ids and names only. Never a token or a hash |
| `PUT /people/:id/role` | for the Users page's role picker: `{ role }`, one of the five. **An admin's token only**: a machine's gets 403 `people-only`, a person who is not an admin 403 `not-admin`. A change that would leave no admin is 409 `last-admin`; an unknown role 400 `bad-role`; an id that is not a person 404 `unknown-person`. Answers `{ id, role }` read back; a refusal changes nothing |
| `POST /invites` | for the Users page: invite someone (`{ email, site? }`); **An admin's token only**: a machine's gets 403 `people-only`, a site's too, a person who is not an admin 403 `admin-only`, and nothing is made or sent. With `site`, an outside site's actor id, the email's link opens `<site's page>?link=<token>` instead of the tracker's set-password page; a `site` that is not a site actor is 400 `not-a-site` and nothing is made or sent. An email a person holds is 409 `duplicate-email`, one with an open invite 409 `duplicate-invite`, no mail sender 503 `no-mail`; otherwise a 7-day `invite` link is made and emailed through Resend, naming who invited them. A send Resend refuses withdraws the link and answers 502 `not-sent`, so no open invite is left. Answered 201 with `{ sent }` and the Users page's lists read back; the log names the actor, never the email or the link |
| `DELETE /invites/:id` | for the Users page: cancel an open invite, so its link is refused as unknown; **An admin's token only**: a machine's gets 403 `people-only`, a person who is not an admin 403 `admin-only`, and the invite stays open. An id that is not an open invite is 404 `unknown-invite`; a used invite stays as the record |
| `GET /projects/:slug` | for Dane's page: one project's details, its operator and owner by name, its web address, logo and GitHub repository, its open count and a count per status, its `members: [{ id, name, addedAt, addedBy }]` (`addedBy` null when the tracker added them), and `canEditMembers`, true for an admin signed in as a person; 404 for an unknown slug |
| `POST /projects/:slug/members` | for a project's Add Member picker: `{ person }`, a person's actor id. **An admin's token only**: a machine's gets 403 `people-only`, a person who is not an admin 403 `not-admin`. Someone already a member is 409 `already-member`; an id that is not a person 404 `unknown-person`. Answers 201 `{ project, members }`, read back |
| `DELETE /projects/:slug/members/:id` | for a member's Remove button: the same 403s; the project's owner or operator is 409 `required-member`, with the reason; someone not a member 404 `not-member`. Answers `{ project, members }`, read back; a refusal changes nothing |
| `GET /projects/:slug/board` | for Dane's page, and **read by outside sites** (StarCaster's Spirality Tasks module, docs/OUTSIDE_SITE_API.md): `{ project, projectName, columns: [{ status, tickets: [{ id, name, priority, tags, assignee, updatedAt, pullRequest, answerIn }] }] }`, the eight statuses in the contract's order, each column's tickets in `queue` order. A test pins this shape; changing it breaks a page outside this repository |
| `POST /account/link` | **no token**: what an emailed link is for (`{ link }` → `{ purpose, email, expiresAt }`), for the set-password page; a used, expired or unknown link answers 400 `used-link`, `expired-link` or `unknown-link` |
| `POST /account/set-password` | **no token**: use an emailed link (`{ link, password, name? }`, a name only for an invite) → `{ purpose, name, email }`; refused with the store's code (`used-link`, `expired-link`, `unknown-link`, `weak-password`, `missing`) and nothing written. The link and the password travel only in the body, never in an address, so neither reaches the log |
| `POST /signin` | **no token**: `{ email, password }` → the person, and a session cookie (`tracker_session`, `HttpOnly`, `SameSite=Strict`, `Path=/`, 30 days). A wrong password and an unknown email get the same 401 `no-match`, "That email and password do not match." After 5 failures for one email in 15 minutes, that email is refused (429 `locked`) for 15 minutes, even with the right password; the count is kept in memory, so a restart forgets it, and setting a password through an emailed link clears it. **No `Secure` flag yet**: the tracker is plain http on the home network; the ticket that opens it to the internet must add it, with https |
| `POST /signout` | **no token**: ends the cookie's session and clears the cookie |
| `POST /account/forgot` | **no token**: `{ email }` → the same answer whether or not the email has an account; an account's email is sent a 1-hour `reset` link through Resend after the answer has gone back. Sent with an outside site's own token (`authorization: Bearer <site token>`), the link opens `<site's page>?link=<token>`; with any other token or none, the tracker's set-password page; the answer is the same either way. The log says whether it went, never the link or the email |
| `GET /documentation` | for the Docs page: every `.md` file in this repository's `docs/` folder and its subfolders, `{ files: [{ path, title }] }`, the folder's own files first. `GET /documentation/<path>` answers one, `{ path, title, text }`; a path outside `docs/` (`..`, absolute, a link out) or not a `.md` file is 404 and reads nothing |
| `GET /all-projects/topics` | for the Topics page's All Projects: `{ topics, tags }`, every project the caller may see (an admin or a loop sees all, anyone else only their own projects, the same `scopeOf` check as `GET /all-projects/board`), each row also naming its `project` slug and `projectName`. Topics are newest first across projects; tags are alphabetical, and a tag used in two projects is two rows, one per project, each with its own `count`. Changes still go to each row's own `/projects/<slug>/topics` or `tags` route (SP-789) |
| `GET /projects/:slug/attachments` | for the Docs page: every file on the project's tickets, newest first, `{ project, attachments: [{ id, ticket, ticketName, name, type, size, addedBy, addedByName, createdAt }] }`, never the bytes. A project the caller is not on is 404, the same as one that does not exist |
| `GET /commands` | for the Docs page's Commands section: `{ commands: [{ name, source, description, steps }] }`, Your commands (`commands/`) then Loop skills (`.claude/skills/`), each by name; `steps` is the `SKILL.md` text below its front matter. No other file is read |
| `GET /projects/:slug/docs` | the project's context documents, newest first, `{ project, docs: [{ id, project, name, type, size, addedBy, addedByName, createdAt }] }`, never the bytes |
| `POST /projects/:slug/docs` | upload one context document, sent exactly as a ticket's attachment (the raw file, `x-file-name`, `x-file-type`), with the same 10 MB limit and refusals. Answers 201 with the document as listed, read back byte for byte |
| `GET /projects/:slug/docs/:n` | one context document, byte for byte, always as a download (the same headers as an attachment's) |
| `DELETE /projects/:slug/docs/:n` | remove one context document, read back gone: `{ removed, name, project }`. One the project does not have is 404. Every `/docs` call to a project the caller is not on is 404, the same as one that does not exist |
| `POST /tickets/:id/attachments` | attach a file: the raw file as the body (`content-type: application/octet-stream`, which a form on another site cannot send, so the cookie may make this one write that is not JSON), its name percent-encoded in `x-file-name`, its type in `x-file-type`. Answers 201 with `{ id, ticket, name, type, size, addedBy, createdAt }`, read back byte for byte. Over 10 MB is 413 `too-large` ("That file is over 10 MB. Attach a smaller one; nothing was saved."); an empty file or no name is 400; nothing is stored. The JSON calls' 1 MB limit is unchanged |
| `GET /tickets/:id/attachments` | a ticket's files, oldest first, without their bytes (the ticket page reads the same list in `thread`) |
| `PATCH /tickets/:id/attachments/:n` | rename one file: `{ name }`, its name only, with the upload's name rules (an empty name, `.` or `..` is 400 and nothing changes). Answers the file as listed with `changed` (false when the name was already that). Writes an `attachment` event, read back |
| `DELETE /tickets/:id/attachments/:n` | remove one file, bytes and all: answers `{ removed, ticket, name }`, checked gone, with an `attachment` event (from its name to nothing). A file not on that ticket is 404 |
| `GET /tickets/:id/attachments/:n` | one file, byte for byte, always as a download (`Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, a sandboxing `Content-Security-Policy`), so an uploaded HTML file can never run as the tracker's page |
| `POST /tickets/:id/clone` | for Dane's page: copy a ticket into another project (`{ project }`), as a new ticket in `Requested` there with one comment naming where it came from; the original does not change |
| `POST /tickets/:id/move` | move a ticket into another project (`{ project }`) under that project's next id, with every comment, event, file, tag and seen mark; answers `{ ticket, from, droppedTopics, addedTags, comments }`. The old id keeps answering every `/tickets/:id` call with the moved ticket. The same project is 409 `same-project`; a caller who cannot change tickets in both projects 403 `cannot-edit`; a project the caller cannot see 404; nothing changes on a refusal. `npm run clickup -- move` is its door |
| `POST /projects/:slug/suggest-next` | ask for the project's next few tasks (SP-250): starts a run and answers at once, 202 `{ run: { id, state: 'running', at } }`; a second start while one is running answers the running one, never a second run. The run makes a shallow copy of the project's `main` from its `repo` into a fresh folder under the system's temp folder (removed afterwards whatever happens), and runs `claude -p` there with the `suggest-next` skill, read-only tools only (Read, Grep, Glob), in restricted mode (`--restricted`, which confines those tools to the copy: without it they read any file on the machine; `npm run check:suggest-confinement` proves it with the real `claude`) and a 10-minute limit; the open tickets (id, name, status, priority, tags, topics, description, newest comments), the project's own topic and tag names, and its context documents (newest first: name, type and size, and the text of a text file, at most 20,000 characters each and 60,000 in all; any other file by name only) go in on standard input, never on the command line. Which `claude` comes from `TRACKER_CLAUDE`, the same setting the title suggester reads (default: the one on the PATH). The recently closed tickets (SP-562: closed within 30 days, newest first, at most 40, each its id, name and ending only) go in the same way. The same sign-in and project rules as `/tickets/check`; a project the caller is not on is 404, the same as one that does not exist. No ticket is written. The body may carry `type`, `guidance` and `shape`: `tasks` (as when left out) or `map`, anything else 400 `bad-field`. A map run (SP-561) puts `wantedShape: "map"` in the input, takes no `type`, and answers one inventory of the subject its guidance names (`tracker/nextSuggest.mjs`) With `leaveOutOperator: true` (the page's Leave Out My Own Steps checkbox beside Type, kept per project in the browser), the run is asked for `loop` work only, an answer item still marked `operator` is dropped (an unmarked one is kept, one to seven left is a good answer), and the kept run and its line on the page say the steps were left out; anything but true or false is 400. |
| `GET /projects/:slug/suggest-next` | the latest run: `{ state: 'running' \| 'done' \| 'failed', suggestions?, message?, at }`, `suggestions` being 3 to 7 `{ title, description, why }`, most useful first, each with any of `about`, `related` (`[{ id, name }]`), `topics`, `tags` and `links` (`[{ label, path }]` or `[{ label, ticket }]`) that checked out against the open tickets, the project's topics and tags, and plain paths (SP-305: anything else is dropped). Each may also carry `whose`, `loop` or `operator`, shown on its row as "Loop" or "Your Step": the run's guess at whether a build pass can do all of it or it needs the operator (a secret value, a billing screen, a browser login or a decision of their own), and it never moves a ticket. The answer also has `repo` the project's GitHub repository, which the page links a suggestion's files to, and `message` a plain reason for a failed run (no `repo` set, no `claude` found, a bad answer, the time limit). Finished runs are kept in the store ("Kept Runs" below), so a reload or a restart still answers the latest, with its `id`; 404 `no-run` before anyone has asked. A map run answers `shape: 'map'` and, done, `map` in place of `suggestions`: `{ title, summary, have: [{ name, note, seen? }], missing: [{ name, why, from }], order, planNote }`, `seen` an open ticket or a plain path, `order` every missing item's name once When two or more kept, unfiled rows are marked `operator`, the page offers File My Steps as One Checklist: one `Requested` ticket, "Do my own steps from the suggestions of <the run's date, Mountain time>", with a `- [ ]` line per row and its description under it. Each of those rows then names that ticket, so File in This Order never files them again and gives the ticket one place. |
| `GET /projects/:slug/suggest-next/runs` | every kept run, newest first: `{ project, runs }`, each as the latest-run answer has it (without `repo`), each suggestion also with `ticket`, the id it was filed as, or null. The same sign-in and project rules |
| `GET /pr-files/:slug` | which files each open pull request on the project changes (SP-349, `lib/prFiles.js`): `{ project, pullRequests: [{ project, number, ticket, repo, head, files, actor, readAt }] }`, by number, `files` sorted. Any sign-in that may see the project. `npm run clickup -- pr-files` reads it, with `--files a,b` or `--task <id>` naming the open pull requests that share a file (exit 3), `--json` for the lanes; the ticket page shows "Changes the same files as SP-12 (PR #40): …" for each |
| `PUT /pr-files/:slug/:n` | record pull request `n`'s files, `{ ticket, repo, head, files }`, replacing what was kept, read back. **A loop's token only**: a person's gets 403 `machines-only`. A ticket not on the project is 404 `unknown-ticket`; files that are not a list of paths 400 `bad-files`, so a failed read is never stored as "no files". `pr-opened` writes it from GitHub (`gh api repos/<repo>/pulls/<n>/files`, checked against the pull request's own count; only an open pull request in the project's own `githubRepo`), and the relay's `pr-files-refresh` again whenever the branch's head commit moves. Deleting an unstarted ticket removes its records |
| `DELETE /pr-files/:slug/:n` | forget pull request `n`'s files once it merged or closed (the relay's `pr-files-refresh`): `{ project, number, forgotten }`, read back. A loop's token only |

The store enforces only what keeps the data true: valid statuses, the
atomic guards, authorship from the token. The contract's rules (only `ask`
sets Dane's statuses, the card checks, the PASS gate) stay in the package
modules and the door, exactly where they are tested today. Moving them into
the server is a later, separate decision.

### Dane's page

Part of the MVP, not an add-on: without it Dane cannot see or answer
anything once ClickUp is gone. Built for a desktop browser, and since SP-836
every page also opens at a phone's own width (the viewport line is in
`index.html`; `web/phone.css` holds every phone rule, all inside one
`max-width: 960px` query, so a screen of 1024 pixels or more is unchanged). On
a phone the header is the logo, the bell and a Menu button; Menu opens the
seven site links, who is signed in and Sign Out, and closes on a pick, on
Escape and on a tap outside. The alarm lines wrap to the phone's width. Three
screens, nothing more:

1. **Waiting on you**: tickets in his two statuses, across every project,
   newest first. This is the one view he uses today. A ticket he has
   already answered while the relay keeps failing is left off it (and off
   the bell), and its page says "Held up: Relay keeps failing since <time>"
   above the card instead (SP-228); a ticket in Queued, Rework, In review or
   Requested says the same of Build, Review or Intake.
2. **A ticket**: the description, the comments (cards drawn with the red
   `NEEDED FROM DANE` banner, machine comments visibly marked as such), and a
   reply box. He answers and says "merge" here. Under Details, a person
   signed in gets a **Change this ticket** panel, open by default: priority,
   tags (chips with a remove button, and a box where Enter adds one),
   assignee (the project's operator or nobody, the only two the contract
   allows), status, name and description (an Edit button opens the stored
   markdown in a text box, with Save and Cancel). The status list offers
   only Requested, Rework, Queued and Live, plus the current status: `ask`
   alone sets Dane's two, and a loop claims and verifies Building and In
   review. The name is locked in this panel, saying why, once a pull request is recorded,
   since the pull request's title must match it; the star after the title can
   still rename such a ticket (the pull request keeps its own title). Each change is saved on its
   own with the ticket's `version` as `ifVersion`, says "Saving…" then
   "Saved", and the page is drawn again from the server, so what shows is
   what was stored. If a loop moved the ticket meanwhile, the save gets 409:
   the page says nothing was overwritten, shows the ticket as stored, and
   does not try again. Any other refusal shows the server's reason beside
   the field and keeps what was typed.
3. **The Tasks page** (Console / List / Lanes): a project's queue, or every
   project's, by stage. It had a Board of cards too, until SP-729 retired it;
   `/board` and `/board/<project>` still answer and open the List.
   On the Console, a Needs your input tile writes its stage as "Needs Input" and, once `answerIn` is true, "Feedback Received" in green (a Ready to launch tile writes "Ready" or "Merging"); a tile in Requested, Queued, Building, In review or Rework writes "Round N" instead of the stage, N being the send-backs plus one (the count itself in Rework). Every ribbon is one line: what does not fit is left out, the next change first, then the age, and "Feedback Received" says "Feedback" on a tile too narrow for both words; the tile's popup keeps them all. On a Round tile the hover title and spoken label give both the stage and the round, and on a Ready to launch tile they keep the full status. In Queued, a task that waits on another (its `Waits on:` line) shows a round link icon (SP-780): on the gap between the two tiles when they are neighbours, otherwise in the waiting tile's top left corner. A click opens a box saying which waits on which and why, from what the tickets already say (the paragraph under the `Waits on:` line, a shared `Sliced from`, the files both change), or "The ticket does not say why."
   On the Console, a click on the empty part of a stage, its name or its count (never on a tile, "+N More", a link icon or an arrow, which each answer for themselves) opens that stage's help in the same dialog the arrows use (SP-800): at most 120 words on what the stage is for, who acts there and where tickets come from and go next. Every other stage, arrow and loop it mentions is a link that swaps the dialog to that help, and the arrow help links the stages and loops it mentions too. A loop link shows the Docs page's own text for that loop. The stage name is a button, so Tab, then Enter or Space, opens it, and Escape closes it.

The page is served by `tracker/server.mjs` at `/` (a ticket at `/t/<id>`)
from `tracker/web/`. `/projects` is a table of every project: the View icon in its Actions column
opens `/projects/<slug>`, that project's details (prefix, operator, open
count, a count per status) with a link to its list. The details page shows each project's logo, web address, GitHub repository (a link to it on GitHub) and owner. The table has no Web Address column: a project's logo, name and a Visit Website icon open its web address in a new tab, and its Open Tickets and Completed Tasks numbers each select the project and open its Tasks page (Completed Tasks equals the Overview page's Tasks Completed, All Time).
On a wide window the details page has two columns (SP-791), the Overview page's own `.overview-columns` layout: the basic details on the left, Tickets by Status on the right; at 800 pixels and under they stack, and Members stays full width below.
Each row's **Project Overview** icon, and an **Overview** link in the
details page's toolbar, open `/projects/<slug>/overview` (SP-438), the
project's Overview page: on the left its **overview**, then its **Key
Links** (web address, GitHub repository, list, Docs and its details
page). A project's overview (SP-439) is its own words about itself, in
Markdown like a ticket's description, written in the **Overview** box of its
Edit project form (`/projects/<slug>/edit`), at most 20,000 characters, empty
by default; the Overview page shows it rendered, and a project with none says
"No overview yet." with a link to Edit project for a person. Only a person
changes it; a database made before it gains the empty column when the
tracker opens it. On the right its **Key
Metrics**: tasks completed all time and in the last 30 days, open tasks,
tasks waiting on the operator (Needs your input and Ready to launch), the
last 30 days' median time from first Queued to Live and how many of the
tasks finished then were sent back to Rework, and a count per stage. The
stage counts are the details page's and every other figure the Reporting
page's (`tracker/pageData.mjs` `projectOverviewOf` reads `reportsOf`), so
the pages never disagree. The metrics also show the **Codebase Size**
(SP-441): GitHub's count of the bytes of code per language on the
repository's main branch, `gh api repos/<owner>/<name>/languages`, shown as
a total ("1.9 MB of code") with the top three languages and their share
(`tracker/codeSize.mjs`). The tracker asks GitHub at most once an hour per
repository, a failed read included; a failed read says "Could not be read",
never a zero, and a project with no repository says "No repository". The
demo answers a made-up size from a stand-in and never calls GitHub. The two
columns sit side by side and stack on a narrow screen. Under them, under a **Tasks** heading with a link to the
project's list (SP-440), are the project's tickets in the Tasks
page's List view, drawn by that page's own code (`drawProject` with `into`):
the same stages, sorting, dropdowns and links, only this project's tickets.
A save from it reads back as on the Tasks page, then draws the Overview page
again where he was; it leaves the project and view the Tasks page remembers
alone, and the Tasks page's Type, Started By and How It Ended filters do not
apply.
The Tasks page's filter bar has a **Show** picker (SP-804): Any, Open (every
stage but Live) and, on one project's List only, Completed (the finished tasks
in Live, by the same rule as the Projects table's Completed Tasks column; the
board marks each Live ticket `finished`). The pick is in the address
(`/list/<slug>?show=open`, `?show=completed`), so a link, a reload and Back keep
it; an unknown value reads as Any. The Projects table's Open Tickets and
Completed Tasks numbers link there (a count of 0 stays plain text), and
arriving by one sets the other filters to Any.
On the List, in one project or All Projects, a checkbox at the left of each row
ticks that ticket, and **Check All** at the left of the filter bar ticks every
ticket in the stages that are open and passes the filters, so a folded Live is
left alone (SP-854). While any is ticked the bar sets Topic (added to the ones
a ticket has), Type, Priority and Assigned To; **Edit All** changes only the
fields set, one ticket at a time through `PATCH /tickets/<id>` with the version
drawn. A ticket refused, or moved by a loop meanwhile, is named with the reason
and stays ticked; the rest are saved. Topic and Assigned To are off while the
ticked tickets are in more than one project. Ticks last through the page's own
redraw, a sort and a fold, and are gone after a reload or on leaving the List.
A person signed in sees a **New project** button above the table: it opens
`/projects/new`, the Create Project form, which files the project and opens
its details page; a refused save shows the server's reason and keeps what
was typed. Each row also gives a person an **Edit** icon, opening
`/projects/<slug>/edit` (the same form filled in, with the slug and ticket
prefix shown but locked), and a **Delete** icon, which asks "Delete
<name>?" and then reads the table again; a project with tickets is refused
with the server's reason and stays. A loop's sign-in sees neither icon.
**Users** in the header opens `/users`: everyone with an account (name
and email), the open invites (email, who invited, when it expires) each
with a **Cancel** button, and an **Invite someone** form that emails a
7-day link. A refused invite (a taken email, a second invite, an email that
did not go out) shows the server's reason and makes nothing; after an
invite or a cancel the page reads the lists again and says it worked only
when they agree. A loop's sign-in sees the names alone. Each row shows the
person's **Role**; an admin gets a picker there instead, whose change is read
back before the page says it worked, and a refusal (the last admin stepping
down) shows the server's reason. Under the invites, **Roles and Permissions**
shows which role has which permission. The roles are recorded and, apart
from deleting a ticket (`ticket.delete`) and changing one (`ticket.edit`:
editing, commenting, files, queue order, tags and topics), both
enforced (anyone else is refused with their role named), not enforced: every
person signed in may still invite (Dane's decision).
**Docs** in the header, between Users and Settings, opens `/docs`. Under Spirality's own documentation (below),
**Context documents** (SP-176): the selected project's own files, newest
first, with name, type, size, who added it and when, a **Download** link
(always saved, never opened in the page) and a **Remove** button that asks
first, naming the file, and reads the list back to check it is gone. An
**Upload Document** button sends one file at a time (over 10 MB is refused
before it is sent); a failed upload or removal says so in a line. Then a
**Task Files** table of every file on the selected project's tasks (the
project picked on the Projects page, else the first), newest first, with
the file's name (which downloads it), the task's id and exact name (which
opens it), its type, size, who added it and when. A project with no files
says so in a line. It reads `GET /projects/:slug/attachments`, which answers
the list without the bytes, to members of the project only; downloads stay
with `GET /tickets/:id/attachments/:n`. Above the table, **Add File** puts a
file on any of the project's tasks (pick the task, pick the file, up to
10 MB) through the same upload call the New Task form uses. Each row has
**Rename**, which asks for the new name and changes the name only, and
**Remove**, which first asks "Remove <file> from <task id> <task name>?"
and, confirmed, deletes it (SP-177). Each change is read back from the
table's own list before the page says it worked; a refusal is said in a
line, with the tracker's own words. Someone not on the task's project gets
the same 404 as for a task that does not exist, and nothing changes.
At the top, above both, **Spirality Documentation** lists every Markdown file
in this repository's `docs/` folder and its subfolders by title (its first
`# ` heading, else its file name) with its path; one opens at
`/docs/spirality/<path>`, drawn the way a ticket's description is, with a
**Back to Docs** link. It reads `GET /documentation` (the list) and
`GET /documentation/<path>` (one file's text), which read only `.md` files
inside `docs/`: a path with `..`, an absolute path, a link out of the folder
or anything else is 404 and nothing is read. Read only; the files change
through pull requests.
Below the task files, **Commands** lists every slash command a session can be given
(SP-179): Dane's own, from `commands/<name>/SKILL.md` (marked Your command),
and the loop skills, from `.claude/skills/<name>/SKILL.md` (marked Loop
skill), each as `/<name>` with its description. A search box filters the list
as it is typed, by name or by what the command does, name matches first.
Clicking one opens `/docs/commands/<name>`: its steps formatted, and Back to
Docs. It reads `GET /commands`, signed in only, which reads nothing but a
`SKILL.md` directly inside a folder directly inside those two (no links, no
deeper files; `tracker/commands.mjs`). `commands/` is a copy: the originals
live in `~/.claude/skills/` on the MacBook, and `npm run commands:copy` run
there refreshes it (it copies only each `SKILL.md`, removes a copy whose
original is gone, and writes nothing when a file looks like it holds a key,
when a name is not plain, or when it finds no commands at all); the refreshed
copy goes in through a pull request.
**Settings** (`/settings`) has a **Database Setup** tab (`#database-setup`, SP-824):
one closed box per project listing every SQL file a loop's card asked Dane to
run, read from the cards themselves (`tracker/sqlHandoffs.mjs`), each row with
the file linked at the commit its card named, its ticket, when it was last
asked for, a copy icon that puts that file's SQL on the clipboard, and Open
Supabase (the project's optional Supabase Address, set on its edit form).
A file he has dealt with is marked (SP-825): Mark as Run or Not Needed on each
row, Mark All as Run on the box (after a question naming the project and the
count), each moving the file to a closed Already Handled list that shows the
mark, who and when, with Undo. The mark is stored per project and file in
`sql_marks` with the newest card's comment id, so a card that hands the file
over again brings it back. Only the project's operator, signed in as a person,
sets or undoes one (`POST /sql-handoffs/marks`, `/marks/undo`; a loop or another
person is 403 and nothing is saved; a list that changed since the page drew is
409). The marks never touch the production banner, text or bell. Deleting a
project deletes its marks. Two reads serve it: `GET /sql-handoffs` and
`GET /sql-handoffs/file`, which serves only a file and commit already on the list.
It also holds the stage colours and, under them,
**Pipeline Controls** (SP-224): for each project the reader may see, how
often each lane wakes, whether the whole pipeline or one lane is paused, the
work-in-progress cap and the model each lane runs on, every one marked
"default" while it has today's value, then the change log, newest first (who,
when in Mountain time, which setting, old value, new value). They live in the
tracker's own data, one set per project (`tracker/pipelineControls.mjs` lists
them, their ranges and their defaults), so changing one is not a code change.
Everyone signed in may read them; only the project's operator, signed in as a
person, may change one: another person and any loop's token are refused
(403), and nothing is logged. A value out of range is refused with a plain
message. The page says "Saved" only when the value the tracker reads back is
the one sent. A lane reads its project's with `npm run clickup -- settings`
(`name=value` lines). The wake times are in use (SP-236): a lane reads its
own before every sleep between passes, and the relay, which launchd starts
on a one-minute tick, runs a pass only once its wake time has passed since
its last start, reading the value after each pass. A read that fails keeps
the last good value and says so in the lane's log. Beside each wake time the
page shows the value the lane last used (from its log; the relay's from the
wake time it kept) and says "Waiting for the lane's next pass to pick this
up" until the two agree. The pause switches are in effect too (SP-237):
before every pass a lane's runner asks `npm run clickup -- pause-check --lane
<lane>` (through `scripts/pause_check.sh`; the relay asks once a tick is due,
before its START line). Paused, it logs `paused by <who> at <Mountain time> —
not starting /<lane>` and sleeps; a pass already running always finishes (it
drains, never kills). Settings that cannot be read count as paused, and the
line says so: a tracker outage pauses every lane until it answers again. The
Pipeline Status pod shows a paused stage as "Paused", and the Settings page
says "Draining: N ticket(s) still finishing" until nothing is in flight. The
model per lane is in effect too (SP-239): before every pass a lane's runner
reads its model (`scripts/lib/modelSetting.mjs`) and adds `--model <id>` to
its `claude` line; Claude's default, settings that cannot be read, or a value
not on the page's list (`scripts/lib/laneModels.mjs`) run today's command
with no `--model`, the last two with one log line saying why. The START line
names the model (`START /loop-build (model: <id or default>)`), and the page
shows beside each lane the model its last pass ran on. loop-build alone also
offers "By Ticket" (`model.loop-build=by-ticket`, `scripts/lib/ticketModel.mjs`):
the runner reads the ticket the pass will claim (the first line of the
claimable queue, then its type) and runs documentation and operational
tickets on Haiku 5.5, fix and untyped tickets on Sonnet 5.5, and features, or a
type the table does not know, on Opus 5.5. A ticket sent back at least once
(`rounds:` on `get`), or stopped by the time limit (the `pass-timeout` note on
it), goes up one model, Haiku to Sonnet to Opus, once however many times, and
Opus stays Opus; history that cannot be read keeps the table's choice, with one
log line saying so. The START line then adds the choice
(`START /loop-build (model: claude-sonnet-5-5, by ticket <id>, documentation, up one after a send-back)`);
a queue or ticket that cannot be read runs the pass on Claude's default with one
log line saying why, and the other lanes refuse the choice. The work-in-progress
cap is in effect too (SP-238): before it claims, loop-build runs `npm run
clickup -- wip-check` (`lib/wipCheck.js`) and claims nothing while the tickets
in flight are at the page's cap.
A browser opening `/projects`, `/projects/<slug>` or `/projects/<slug>/overview` gets the page; the page's own
call to the same address gets the data. `/users` is the page alone; its data
is still `GET /people` (the onboarding scripts read it), and a browser opening
`/people`, the page's old address, is sent on to `/users`. `node tracker/demo.mjs` starts a throwaway tracker
with test data to try it.

A person signs in to the page with their email and password and stays
signed in for 30 days, through a cookie the page's own script cannot read;
no token is kept in the browser. "Forgot password?" asks for an email and
sends a 1-hour reset link to it if it has an account, saying the same
either way. The page shows a count of tickets waiting on him in the
browser tab's title, so a pinned tab tells him at a glance.

A weekly report's page is headed "Weekly Report, <week>" and has a menu of its
sections under the heading (SP-624): Top Five Developments, then Dev Progress
Report. One shows at a time, Top Five Developments first; the address keeps the
pick (`#top-five`, `#dev-progress`). The sections are one list,
`REPORT_SECTIONS` in `tracker/web/render-docs.mjs`; a report from before the
Top Five existed says so in that section.

Each project's newest weekly report also carries a **Top Five Developments**
section (`tracker/topDevelopments.mjs`): up to five developments
of the week, each a headline, one paragraph on what changed and why it matters,
and the tickets it groups. Claude writes it (`claude -p` with the
`top-developments` skill, restricted, no tools, the week's Live tickets on
standard input only) after the report exists, from the tracker's hourly check;
it is kept once per report (`top_developments`) and never rewritten. A week with
nothing Live gets one line saying so and never runs Claude. A failed run saves
nothing, is logged, and is tried again at the next check; the report's page says
"Being written; check back within the hour" until then, or why it could not be
written. Only a project's newest report is written.

The Reporting page's side panel is **Weekly Reports**: with a project picked,
its 10 newest weekly Dev Progress Reports (`GET /projects/<slug>/progress-reports`);
with All Projects, the newest report of each project the reader can see
(`GET /reports/weekly`, which first writes any report that is due, like the
Docs page). Each row links to the report's page; **Show More Reports** adds the
rest in a scrolling box. (`GET /reports/recent`, the old Recent Tasks read, is
kept, unused by the page.) **Diagnostics**, which had that place, is hidden for
now: its server read and drawing code are kept so it can be placed elsewhere.
As built, its **Alerts Needing You**
lists, for every project the reader can see, only what is their own move: the
tickets in their statuses (the bell's own verdict, with each card's
`Your move:` line; "Cannot tell" where the verdict cannot decide) and every
ticket tagged `noticeboard` that is assigned to them, whatever its status,
Team chat excepted (`tracker/diagnostics.mjs`). A row goes the moment the
thing is no longer theirs. `ALARM:` posts are not listed: an alarm is an
event, texted and kept on Team chat, and does not say whether it is still true
or whose move it is. A standing problem is a health check; something only the
operator can do reaches them as a ticket in their status or a noticeboard
assigned to them. It reads only what the tracker already keeps, and adds no
alarm, text or post. A source it cannot read is named, never shown as all
clear.

Under it, **Overall Health** is one Green, Amber, Red or Cannot Tell line for
each check, with its last good reading in Mountain time. The Mini's rows come
first (only for a reader who can see the tracker's home project), then each
lane of each project the reader can see: the home project and every checkout a
lane's launch agent names (`SPIRALITY_PROJECT`, else its working directory). These
are read from this machine's own files, with the heartbeat's readers and limits.

| Check | Read From | Amber | Red |
|---|---|---|---|
| Each lane | `<logDir>/<lane>-<job>.log`, judged as `lib/heartbeat.js` judges it | Paused (this lane or the whole pipeline) | Quiet: the rule that posts the heartbeat's `ALARM:` |
| Free Disk Space | the volume holding the log folder (`lib/diskSpace.js`) | below `disk.warn-gb` | below `disk.alarm-gb` |
| Available Memory | the newest block of `<logDir>/<lane>-memory-readings.txt` (`lib/memoryPressure.js`) | below `memory.warn-pct` | below `memory.alarm-pct` |
| Off-Mini Copy | the nightly backup's log (`offMiniCopyState`) | the newest try failed, or switched off | older than the heartbeat's 36 hours, or no good copy |

Cannot Tell: a missing or unreadable file, a lane with no launch agent, a date
in the future, or a memory reading more than 5 minutes old.

Two more rows, for each project whose record names a GitHub repository, are
checked live through `gh`: each call has 5 seconds, and each answer, a failed
one included, is kept for a minute.

| Check | Read From | Amber | Red | Cannot Tell |
|---|---|---|---|---|
| Main's Build | the newest finished run among the last 5 on `main` (`tracker/ciState.mjs`); cancelled and skipped runs are passed over | never | it failed, with when the unbroken line of failures began | GitHub could not be read, or no finished run |
| Stuck Pull Requests | the `Ready to launch` tickets, on the limits in `lib/staleReady.js` | one or more past its limit | a pull request closed without merging | a pull request's state could not be read |

Where Stuck Pull Requests has more than one of these, Red wins, then Cannot
Tell, then Amber.

Last in each project's group come the **checks it reports for itself**, for
what only that project or its machine can know. A watchdog sends one with
`npm run clickup -- health-report --check "<Name>" --state ok|warn|alarm
--every <minutes> [--note "<one line>"]` (`PUT /health-reports/<project>`; a
loop sign-in only, a person is refused). The tracker keeps the newest report
per project and name: `ok` is Green, `warn` Amber, `alarm` Red, the Reading is
the note, and Last Good Reading is the newest `ok`. A report older than twice
its own `--every` is **Cannot Tell**, "No report since <time>", whatever it
last said. The same name sent again replaces it; `npm run clickup -- health-report
--check "<Name>" --clear` (`DELETE /health-reports/<project>?check=<Name>`,
a loop sign-in only) removes that one check's report and reads back that it is
gone. A report changes no ticket and sends no text or bus post.

### Hung-up tickets on the pages (SP-815)

`consoleOf` and `boardOf` (and the All Projects board) give each ticket
`hangup`: null, or `{ reason, move, since, holdsUp }`. `reason` is one plain
sentence naming no ticket, only ids; `move` says whose move it is ("Yours", "A
hand-run session", "The build loop", "The review loop", "The relay"); `since`
is an ISO time; `holdsUp` counts the open tickets waiting on it. Each answer
also carries `hangupsCheckedAt`, the ISO time of the last good check, or null
before the first. The check runs at start and every five minutes
(`tracker/hangups.mjs`); a page read runs none. A ticket whose status changed,
or that got a comment, after the check answers `hangup: null` at once. The
rules are in `docs/WATCHDOGS.md`.

The Console and Lanes draw it (SP-816): a hung-up ticket's tile carries a red
dot with a black border in its middle (`renderHangupDot`), its popup gains
"Hung Up:", "Whose Move:" and, when others wait on it, "Holds Up:", and its
spoken label ends "; hung up: <reason>". When `hangupsCheckedAt` is missing or
over 15 minutes old, both pages show "Hangup check has not run." or "Hangup
check last ran at <Mountain time>.". The demo tracker runs the check at start.

When `move` is "A hand-run session" the dot is green (SP-884). Clicking it
opens a dialog (`openHandRun` in `tracker/web/page-console.mjs`) with the
ticket's title, its short description, the reason and a prompt to copy into
Claude Code (`handRunPrompt`). For such a ticket only, `boardOf` also sends
`summary`, the short description the Console already gets for every ticket.

### Kept Runs and Filed Suggestions

Every finished Suggest Next Tasks run is kept (table `next_suggestion_runs`),
done or failed, with its type, guidance and suggestions or map: the newest 50
per project, the oldest dropped. A database from before kept one run per
project; on first opening, that row becomes the project's first kept run.

A ticket filed from the panel carries a mark: `POST /projects/:slug/tickets`
takes `suggestion: { run, places }`, the run's `id` and the suggestions'
numbers in it, counted from 1 (one for File in This Order, several for File My
Steps as One Checklist). The ticket answers `suggestion: { run, at, places }`,
and the kept run records the ticket against each place. A run that is not
kept, or a place past its list, is refused (400 `bad-suggestion`) and nothing
is filed. The ticket page shows "Filed from a Suggest Next Tasks run, <date>"
beside Started By, and `npm run clickup -- get` prints it on a `from:` line.
A ticket filed any other way, a map filed as one ticket included, has no mark,
and tickets filed before this have none. A move keeps the mark.

The Reporting page's **Suggestions** section (SP-568) counts, for the project
and timeframe picked, the kept task runs by when they finished: **Runs** (a
failed one included, with nothing shown), **Shown** (the suggestions they
listed), **Filed** (those with a ticket recorded), **Percent Filed**, and how
the filed ones stand: **Still Open** (not Live), **Done** (Live and counted as
finished, so no ending recorded reads as done), **Duplicate**, **Won't Do** and
**Other** (a Test, or a ticket deleted since), read from each ticket's own
ending, never its name. One ticket filed for several suggestions counts once
for each. The same columns are split by **Run Type** (the type the run was
asked for, or Any Type) and by **Guidance** (given or not), each adding up to
the totals. Map runs are not counted, and the Type picker does not apply. Only
kept runs are counted: the newest 50 per project, none from before they were
kept. The figures come with `GET /reports` as `custom.suggestions`.

### Reporting's Video Button

An admin sees a video icon just right of Reporting's filter bar, on the bar's
own row (SP-878). One click makes the sped-up pipeline film
(`docs/PIPELINE_VIDEO.md`) for the Project, Type and dates showing, All Time
sent as All Time. The icon is **Make** when no kept film matches the filters,
the percent done while one is being made (whatever the filters say, because
only one film is made at a time), and **Play** when a kept film matches.
Play opens a dialog with the film, Download, Make Again and the other kept
films; closing it stops the video. The button is not drawn for anyone but an
admin signed in as a person, and the four calls refuse everyone else (403):

- `GET /films` the film being made (percent and its filters), a failure with
  its reason in plain words, and the kept films;
- `POST /films` starts one (`{ project, type, from, to }` or `{ all: true }`),
  checked with the command's own checks; 409 while one is being made;
- `GET /films/<id>/play` and `GET /films/<id>/download` stream the file from
  disk and answer `Range` requests (206, or 416 for a part outside the file),
  so skipping ahead works and no whole film is held in memory. A film is
  asked for by the id the kept list gave, never a file name or path.

The film runs as its own detached process, so a server restart does not stop
it; progress is read from the films folder's status and lock files, and a run
that died is reported failed. The page checks every few seconds only while a
film is being made, redraws only the button, and stops when it is left.
`media-src 'self'` is the one addition to the page's security rule. Each
start, finish and failure is one line in the tracker's log. The demo
(`tracker/demo.mjs`) makes a tiny made-up test pattern in a few seconds.

### Tasks by Day: Bars That Open and Annotations

Every bar on the Tasks by Day chart opens a large dialog (click, or Tab then
Enter or Space). Its right column lists the tasks that bar counts: id (a
link), name, type, status, and the project on All Projects. The server puts
each ticket in its day's list in the same pass that counts it
(`custom.days[].tasks.started` and `.finished`, each ticket `{ id, name, type,
status, project }`), so a bar's number is its list's length whatever the
Project, Type and timeframe pickers say. The left column holds the day's
form to add one, with every annotation made on that day listed under it,
oldest first. A small mark on the chart opens its day too, so an annotation
is reachable when the Type picker or series buttons hide the day's bars; it
opens the bar that is switched on and has tasks that day, and the mouse reaches
it as the keyboard does. While a save or delete waits the dialog is busy: the box is read-only, Add, Delete and the close button do nothing and Escape is stopped, so the reply always meets the dialog it was sent from and a failure is said beside the text typed (in the page's message strip, with the text, if the dialog is somehow gone). The old chart takes no clicks while new figures load after a picker changes. The task list scrolls in its own box under fixed headings. When the Type picked has no
tasks in the range the chart is one line of text and carries no marks.

An annotation belongs to a calendar date (the one the chart names for that
bar) and a project, or to all projects; both bars of a day show it, and a day
with one carries a small mark on the chart. It lives in the `day_annotations`
table (`id`, `project` empty for all projects, `date`, `body`, `author`,
`at`), added to an existing database when it opens and changing nothing else.
Text is 1 to 2,000 characters, shown as plain text, never as markup.

`GET /day-annotations` (optionally `?project=<slug>`, `from`, `to`) answers
the annotations the reader may see: a project's own plus the all-projects
ones, or every one on All Projects. A person limited to certain projects sees
only those projects' annotations, never an all-projects one. `POST
/day-annotations` (`{ project, date, body }`) is a person's alone, never a
loop's (403), with a role that may change tickets on the project; an
all-projects annotation needs a role that may change tickets and sight of
every project. `GET /day-annotations` also says `canAnnotate`: whether this
reader may write on the picked project, which decides whether the page draws
the form. Deleting a project deletes its annotations. `DELETE /day-annotations/<id>` is its author's or an admin's.
Each write is read back before the page says "Saved."

### The Add Task Box's Suggested Titles

The green Add Task button, at the right of the trail's row, opens the Add
Task box above the filter bar and shuts it again, as the box's own × and Close
do (SP-722, SP-730). With All Projects,
its one Project picker and the Priority picker share the top row; the Suggest Tasks
button sits right aligned on the row below, beside the title toggle.

The Add Task box opens with a toggle (SP-248): **Suggest a Title** shows only
the Description; **Write My Own Title** shows the Title too. In Suggest a
Title the first submit, "Suggest Titles", sends the words to
`POST /projects/:slug/tickets/suggest-titles` and shows the five titles to
pick from. In Write My Own Title the button reads "Submit Task" from the
start and files his title as typed; a "Suggest Titles" button beside it asks
for the list anyway, his own first ("Keep my title: ..."). "Suggest Again"
asks for a fresh five; editing the words puts the box back to its first
stage. The picked title goes through the project check below and is
filed exactly as shown. When the suggester fails, the box says why in one
line and shows the Title field, so he can type one and file. The toggle is
kept in the browser and outlives a filing.

### The Add Task Box's Project Check

Before the Tasks page's Add Task box files a request, it asks the server
whether the words fit another project better, and if one clearly does, asks
"Did you mean for that to be associated with project X?". It is plain word
matching on the tickets already in the tracker, no AI; the rules are written
out at the top of `tracker/projectGuess.mjs`.

**The bar is a better hit rate, not a perfect one.** Dane, on SP-225, "The
Add Task box keeps asking whether a Spirality task belongs to WaveCenter"
(2026-11-11): "It doesn't have to be perfect. Just a better hit rate is a
win." Before SP-225 everyday words two projects share added up over a long
request (WaveCenter is itself about scoring tasks, so "task" is in most of
its tickets), and nearly every request about the Tasks page asked about
WaveCenter. SP-225 made a word the project being filed into already uses
count for no project.

**How to measure it: the replay.** Every ticket whose description has a
`## Asked` block holds Dane's own words, verbatim (the fenced block's first
line is his title). Take those words as a fresh request, with the ticket
left out of its own project's tickets, and run `guessProject`:

- filed into its own project, any suggestion is a **false alarm**;
- typed into each other project that has tickets, naming the ticket's real
  project is a **catch**.

The tickets come from `GET /projects` and `GET /projects/<slug>/tickets`.
Fetch them one project at a time; `tickets --json --include-closed` reads
every ticket's history and is slow over the home network. On 2026-11-11, 149
requests:

| | Before SP-225 | After |
|---|---|---|
| False alarms | 35 of 149 | 5 of 149 |
| Catches | 128 of 596 | 117 of 596 |

A change to the check should be run against the replay and say both numbers
in its pull request. Ideas for when there is more data are parked on
SP-227, "Improve the Add Task box's project check hit rate as the tickets
grow" (`deferred`).

### How the loops switch over without a rewrite

The modules in `lib/` read ClickUp-shaped objects (`comment_text`,
`user.id`, `date`). Rather than change them, the door gets a seam:

1. **The door talks to a "tracker", not to ClickUp.** Two implementations:
   the current ClickUp one, and ours, which hands back objects of the same
   shape. The project config says which one a project uses. Every command,
   guard and test stays as it is. (This is the same move-don't-rewrite rule
   as Phase 1.)
2. **The machine stamp keeps being written** while both trackers exist, so
   the readers stay correct on either. It is retired in a later ticket, once
   no project reads ClickUp.
3. **An importer** copies a project's Loop Queue, tickets and comments, into
   the new store, and keeps a map from old ClickUp ids to new ones, so old
   PR links still resolve.

### The order

1. **Spirality first.** It is the smallest queue and its own first customer.
   Import, switch the config, run both loops for a week. ClickUp's list stays
   read-only as the archive.
2. **WaveCenter**, then **StarCaster** (which also needs the bus, see below),
   each by changing its config and importing its queue.

This fits the existing plan: Phase 2 moves the door into the package. The
seam should be built as part of that move, so we do not carry ClickUp's door
into the package only to cut it open again.

### Not in the MVP

Built later, from this core, only when a real need appears: a phone layout
and phone notifications (the bus, StarCaster's alarm list, came later: see "The bus" below),
search, more than one person, per-client environments, live
updates instead of the relay's 10-minute poll, server-side contract rules.

## Running it

**Which code is running.** `GET /running` (signed in, like every other read;
a lane's token works) answers `{ "commit": "<40-character sha>", "startedAt":
"<ISO time>" }`: the commit the server's own checkout was on when it started,
read once at start, and when it started. A commit made or pulled afterwards
does not change it, because it says what the server loaded, not what is on
disk. A lane compares it with a merge to learn whether the tracker is yet
running that merge. Where git cannot say (no git, not a checkout) the server
still starts, logs one `running commit:` line, and the commit is `null`, never
a guess.

The commit is read first thing when the server starts, before Doppler is asked,
so a pull landing during start-up cannot change it. It names the server code:
the page files under `tracker/web` are read from disk on each request, so they
can be newer than the commit it names.

The tracker runs on the Mini as two launchd jobs (launchd is the Mac's own
service manager: it starts a job at login, restarts it if it stops, and
survives a reboot). `scripts/install_loop_runner.sh` installs them beside the
loop lanes, but only for a project whose project config names a
`trackerPort`; a project without one gets no tracker jobs. Installed that
way they are **desktop-session jobs**, which stop when the Mac's desktop
session ends; one command makes them **system services** that start at boot
with nobody logged in ("As system services", below).

| Job | What it does |
|---|---|
| `<launchdPrefix>.tracker` | Runs `tracker/server.mjs`, kept alive: if it stops, launchd starts it again within seconds. |
| `<launchdPrefix>.tracker-backup` | Runs `scripts/run_backup.sh` every night at 03:15 Mini time: the backup, then the log trim, with an ALARM on the bus when a night fails. |

The settings come from the project config (`spirality.project.json`):

- **`trackerPort`**: the port it listens on (Spirality: `4180`).
- **`trackerHost`**: `0.0.0.0` lets every machine on the home network reach
  it, so Dane's desktop opens `http://<the Mini's address>:4180`. Leave it out
  for `127.0.0.1`, the Mini only. Nothing outside the home network can reach
  it either way unless the router is told to forward that port, which it is
  not. The first start may make macOS ask whether `node` may accept incoming
  connections; answer Allow.
- **`trackerDataDir`**: the folder holding everything (Spirality:
  `~/spirality-tracker`):
  - `tracker.db`: the database (with `tracker.db-wal` and `tracker.db-shm`
    beside it while the server runs; they belong to it, never delete them).
  - `backups/tracker-YYYY-MM-DD.db`: one copy per night, the newest 14 kept.

**A ticket goes Live once the running tracker has its merge** (SP-617). When a
merge changes a file the server loads, the relay leaves the ticket in its status
with a note and checks `GET /api/running` (SP-618) on every pass; the ticket
moves to Live when that commit contains the merge, whichever lane's sync did the
restart. Fifteen minutes after the merge with no restart, it posts one note and
one bus line, and keeps checking. Merges that change nothing the server loads go
Live at the merge, and a project's own server is not checked.

**After a merge, the server restarts itself onto the new code** (SP-150). A
pull only replaces files on disk; a running server keeps the code it started
with. So every lane's sync of main (`scripts/run_relay.sh` and
`scripts/loop_runner.sh`, through `scripts/lib/tracker_restart.sh`) notes
where main was before it synced, ahead of the step that puts a checkout back
on main, since that step can move main too. When the sync moved main and the
change touches **a file the server loads**, it asks the running server to
stop (a stop signal to the process listening on `trackerPort`, after checking
that process is `tracker/server.mjs`), and launchd, which keeps the job alive,
starts it again on the new code. It waits up to 20 seconds for the old process
to be gone and the new one to answer on `trackerPort`, and writes one line to
that lane's log: `tracker restarted for <old>..<new>`, or a line in capitals
beginning `TRACKER RESTART` / `TRACKER NOT RESTARTED` saying what went wrong
(including when it could not tell where main was, or what the server loads,
or found nothing, or something else, listening on the port). Each failure
line ends with what to do by hand: the command below; or, when nothing is
listening, to check the tracker log (launchd should be starting it) and how
to start the job in either domain; or, when another program holds the port,
to find out what it is before stopping anything.

The restart needs neither `sudo` nor the desktop session (SP-489). Until
then it was `launchctl kickstart -k gui/<uid>/...`, which only reaches a job
in the logged-in desktop session; a job that runs as a system service
started at boot can be kickstarted only by an administrator, which the lanes
are not. A stop signal from the same user works for the job in either place.
To restart the tracker by hand, the same way:

```bash
kill $(lsof -nP -t -iTCP:4180 -sTCP:LISTEN)   # 4180 = trackerPort; launchd starts it again within seconds
```

"A file the server loads" is the whole `tracker/` folder, every module
`tracker/server.mjs` imports from outside it (in `lib/` and `scripts/`),
followed import by import by `scripts/lib/trackerFiles.mjs` so the list cannot
fall behind the code, plus `spirality.project.json` (read at startup),
`package.json` and `package-lock.json`. `node scripts/lib/trackerFiles.mjs`
prints the list. A test loads the real server and fails if it loads a file the
list misses. Files only the command-line tools load (such as
`scripts/tracker/clickupTracker.mjs`, behind `npm run clickup`) are not on it:
each command starts fresh and already runs the new code.

The loop lanes restart after `npm ci`, and the relay runs `npm ci` itself when
the pull changed the package files, so a merge that adds a dependency
restarts onto it. Only the lane whose sync brought the change in sees main
move, so the restart happens once, and its line is in that lane's log:
`grep -h "tracker restart" ~/loop-logs/<projectSlug>-*.log | tail -1`.
A pull that changes nothing the server loads restarts nothing, and a project
with no `trackerPort` (or a checkout with no `tracker/server.mjs`) never
restarts anything. The server is down for a few seconds during the restart.

**As system services** (SP-491). On 2026-12-01 at 11:39 PM the Mini's
WindowServer hung and macOS ended Dane's desktop session; the Mini did not
restart, but every job in that session stopped, the tracker with them, and
https://spirality.alphire.agency answered 502 until he logged back in. So the
tracker and its nightly backup can run as system services (LaunchDaemons, in
`/Library/LaunchDaemons`): macOS starts them at boot, with nobody logged in,
and a desktop crash or a log-out leaves them running. They still run as the
Mac's own user (the plist's `UserName`), so they read the same database and
write the same logs. The loop lanes and the relay stay desktop-session jobs:
they need the Claude sign-in and Doppler login that live in that session, so
a desktop crash still pauses the loop, but no longer takes the site down.
What that looks like and how to bring the lanes back is in
[MINI_CRASHES.md](MINI_CRASHES.md#when-the-desktop-session-ends-and-the-mini-keeps-running).

Writing to `/Library/LaunchDaemons` needs administrator rights, so Dane runs
the one command, which asks for the administrator password:

```bash
sudo ~/WebApps/spirality/scripts/install_loop_runner.sh --system-tracker
```

Run without `sudo` (as a session would), it changes nothing, prints that
exact command, and exits 3. With it, for each of the two jobs it stops the
desktop-session copy and sets its plist aside (two trackers would fight over
port 4180), saves the system plist already there (a re-run), loads the new
system copy and reads the load back. For the tracker, launchd having the job
is not enough (a server that crashes on every start is "loaded" too): it
waits up to a minute (`TRACKER_ANSWER_WAIT_SECONDS`) for `/me` to answer
401. Only then are the set-aside and saved plists deleted. If the new copy
does not load or the tracker does not answer, it says so with `NOT LOADED`,
`NOT ANSWERING` or `NOT INSTALLED`, then `FAILED`, never `Done`, removes the
new plist, and puts back what ran before: the saved system copy if there was
one, loaded again; the desktop copy only when no system copy is running, so
two trackers never end up on one port (from the state where both were
installed, the desktop plist stays set aside in the log folder, and the line
says where). When a stop does not finish in
time, nothing more is changed, and the line printed names the exact
`launchctl bootstrap` command that starts the job again should the stop
finish later. To see the two plists first, without writing
anything: `./scripts/install_loop_runner.sh --print-system-plists`.

To check: `./scripts/install_loop_runner.sh --status` shows each tracker job's
`kind:` (`system service` or `desktop-session job`), still knocks on the
tracker (`answers: yes`), and says whether the tracker has its keys for a
restart with nobody logged in (`keys:`, or `KEYS NOT READY:` with why;
"Its keys with nobody logged in" below). A later `./scripts/install_loop_runner.sh` leaves a
job that is a system service alone, and `--uninstall` says it was left.

To restart it by hand, the `kill` above works for either kind. With
administrator rights, `sudo launchctl kickstart -k system/com.spirality.tracker`
does the same. To undo (both jobs back in the desktop session, written afresh
and loaded; a desktop copy already running is stopped first, so launchd does
not refuse the load):

```bash
sudo ~/WebApps/spirality/scripts/install_loop_runner.sh --uninstall-system-tracker
```

The undo needs Dane logged in to the Mac's desktop (Screen Sharing works):
with nobody logged in there is no desktop session to load the jobs into, so
it refuses and changes nothing rather than leave the site down until the
next login.

**Its keys with nobody logged in.** The Mac's own Doppler login is kept in
the login keychain, which stays locked until someone logs in, so a server
started at boot could not read the email and suggestion keys with it. The
server reads Doppler with the lanes' own service token instead
(`dopplerLaneTokenFile`, made by `scripts/move_operator_token.sh`; it reads
the lanes' `dopplerConfig` and nothing else, the only config the server
reads), handed to each Doppler command as `DOPPLER_TOKEN` and never logged
(`tracker/dopplerAccess.mjs`). The log's first lines say which:
`Doppler: through the lanes' service token from ...`, or `Doppler: through
this machine's own login, because ...` with the reason. The backup's failure
report (`scripts/run_backup.sh`) reads its tracker sign-in the same way.
That file is not on the Mini until Dane runs `bash
scripts/move_operator_token.sh` (it writes to Doppler, so it is his step, no
`sudo`). The installer checks for it and never fails the install over it,
since the site stays up either way: `--system-tracker` and `--status` print
`KEYS NOT READY:` with the reason and the two commands that fix it, the
token script first and then a tracker restart. So Dane's order is the token
script, then `sudo ... --system-tracker`.
GitHub's `gh` keeps its sign-in in a file (`~/.config/gh/hosts.yml`), so the
pull request checks and the off-Mini copy need no keychain.

Not checked yet: the hand-over text, and the `ALARM:` text from a Team chat
ticket, drive the Messages app, which may need the desktop session. Only the
real switch can show whether a system service can still send them, so the
installer's closing lines say to check the next text, and name the undo
command. The tracker log's `hand-over text:` line and that next text tell.

**A boot before the network is up.** Started at boot, the server can ask
Doppler before Wi-Fi or DNS is up. It never waits for that to start serving:
it starts with the email and the Claude sign-in for suggestions off, and asks
Doppler again in the background at growing gaps (15 seconds up to 8 minutes,
about a quarter hour in all, `tracker/keysRetry.mjs`), turning each on the
moment Doppler answers, with the same log line a normal start writes. A key
that is missing from Doppler is not asked about again; only a Doppler that
could not be read is.

Logs are in the configured log folder: `<projectSlug>-tracker.log` (one line
per write, and per read the tracker refused or could not answer: method,
address, answer, actor id; never a token. A read that succeeded, a page
served or a redirect writes no line: they were about 99 of every 100 lines
and nobody read them. Sign-ins, refusals, errors and named events such as a
deleted ticket are logged as before) and
`<projectSlug>-tracker-backup.log` (one `backup OK` or `backup FAILED` line
per night).

**The public address** (SP-152). StarCaster's server runs on Vercel, outside
the home network, and calls the tracker at `trackerPublicUrl`
(`https://mac-mini.tail7fc5c6.ts.net:8443`). That address is Tailscale
Funnel: Tailscale, already running on the Mini for StarCaster, answers https
there and hands each request to the tracker on `127.0.0.1:<trackerPort>`. No
router port is opened and no other account is involved. Port 8443 keeps it
apart from StarCaster's own Funnel routes on 443.

Through the public address the tracker serves **its whole page as well as
its API** (SP-162): Dane chose on 2026-11-09 to give his team the same page
from the internet as on the Mini, limited by each person's role and
projects, so it is built only once. That puts the admin screens on the
internet too, behind the same sign-in. Signed out, the page shows only its
sign-in screen; every data call needs a token or a session, except the two
that start one, and both are limited:

- **Sign-in** locks an email for 15 minutes after 5 failures in 15 minutes,
  counted **per door**: five wrong passwords through the public address lock
  only the public address, so tries from the internet can never lock Dane
  out of the Mini's page (and the other way round). Old entries are dropped,
  so emails tried at random do not pile up in memory.
- **Forgot password** sends one account at most one reset email every 15
  minutes and 4 a day, and each door sends at most 20 an hour in all. A
  refused one answers the same "on its way" (the log says why), so a loop
  against the public address can neither flood an inbox nor use up the
  Resend account that also carries the hand-over emails. An email with no
  account sends nothing and counts against nothing.

The session cookie carries `Secure` and every answer carries
`Strict-Transport-Security` there; on the home network (`trackerUrl`, plain
http) neither, so the Mini's page keeps working. The tracker knows a request
came through Funnel by what Funnel adds (`X-Forwarded-Proto: https`, a
`Tailscale-Funnel-Request` header, the public name as `Host`); someone on
the home network who sends those by hand only gets the stricter answer.
Every address in the page is relative to the name it was served under, and
the session cookie names no `Domain`, so the page also works under another
https name that forwards to the public address.

`scripts/install_tracker_funnel.sh` puts the route on, checks it and takes it
off. It reads the address, the tracker's port, the launchd job that keeps
Tailscale running (`tailscaleLabel`) and Tailscale's socket
(`tailscaleSocket`) from the project config, and writes only the one port in
the address:

| Command | What it does |
|---|---|
| `scripts/install_tracker_funnel.sh` | Puts the route on. Refuses (exit 3) if the running tracker is on code from before the public address (it would be published with no `Secure` cookie and no `Strict-Transport-Security`) or if the port already carries another route. Reads every route back: ours must be there and every other route (StarCaster's 443) exactly as it was, or it says FAILED. |
| `scripts/install_tracker_funnel.sh --status` | Says whether Tailscale's job is loaded, whether the route is on, and what `/me` answers on the Mini and at the public address (401 = reached, not signed in). Exit 0 only when all of that is right. |
| `scripts/install_tracker_funnel.sh --off` | Takes the route off and reads it back; the other routes are left as they were. |
| `sudo scripts/install_tracker_funnel.sh --system-tailscale` | Runs `tailscaled` as a system service under `tailscaleLabel` (SP-492), which macOS starts at boot with nobody logged in: the same program, state folder and socket as before, run as the Mac's own user, so no new sign-in. The desktop-session job on that socket (StarCaster's, on the Mini) is stopped and its plist set aside first. If the new copy is not signed in under the public name within a minute, or the run is cut off part way (hang-up, Control-C, TERM, an unexpected exit), it is removed and the old job put back, never both left to start at boot and login; every step goes to `<logDir>/<projectSlug>-tailscaled-switch.log`. A route that is off (a new Mac) is said, not failed. Without `sudo` it changes nothing and prints the command (exit 3). |
| `sudo scripts/install_tracker_funnel.sh --uninstall-system-tailscale` | The undo: removes the system service and puts the set-aside desktop job back, loaded, and waits for it to answer signed in. Refuses, changing nothing, when nothing was set aside or nobody is logged in. |

Putting the route on waits up to a minute for the public address to answer:
on a port Funnel has not served before, Tailscale fetches its certificate on
the first call. If it still has not answered, the script says so and exits 1
with the route on; run `--status` again a minute later.

Over ssh from the MacBook, put Homebrew's folder on the path first: an ssh
session's path has no `node`, and the script stops with
`node: command not found` (exit 2).
`ssh mac-mini 'export PATH=/opt/homebrew/bin:$PATH; cd ~/WebApps/spirality && ./scripts/install_tracker_funnel.sh --status'`

`Strict-Transport-Security` covers the whole name, not one port: a browser
that has opened the public address once keeps to https for every port of
`mac-mini.tail7fc5c6.ts.net` for a year. That is harmless today, because
StarCaster's routes there are https too.

The route survives a reboot: `funnel --bg` is saved in Tailscale's own
state, so it comes back whenever Tailscale does. To check from outside, on a
phone on mobile data open `https://mac-mini.tail7fc5c6.ts.net:8443/me`; it
shows `{"error":"unauthorized",...}`. From a computer on the tailnet, 8443
is closed by the tailnet access rule (StarCaster's `docs/TAILSCALE_POLICY.md`),
which Funnel traffic does not pass through; use mobile data.

**The page's own name** (SP-164). People outside the home network open the
tracker at an https name of our own, `spirality.alphire.agency`, rather than
the Funnel address. A name cannot simply point at Funnel (its certificate is
for the `ts.net` name), so a tiny Vercel project takes the requests under the
new name and passes every one on, path and query as they are, to
`trackerPublicUrl`. Its whole content is one file,
`sites/tracker-page/vercel.json`, made from the project config by
`node scripts/tracker_page_site.mjs`; `npm run check:tracker-page` (part of
`verify`) fails when the file and `trackerPublicUrl` disagree, so it is never
edited by hand. Nothing else goes in that folder: Vercel would serve a file
there in place of the tracker's own answer at that path. The tracker does
everything else: sign-in, roles and projects work exactly as on the Mini,
and the cookie, which names no `Domain`, is kept by the browser for the name
it opened. Requests arrive through Funnel, so they get the public address's
`Secure` cookie, `Strict-Transport-Security` and per-door sign-in locks.

When `trackerPageUrl` is set in `spirality.project.json`, the invite and
reset emails link there instead of `trackerUrl` (the server reads it when it
starts). It is set to `https://spirality.alphire.agency` (SP-209), after the
name below answered with the tracker's page.

Moving the name. **Done 2026-11-10**: `spirality.alphire.agency` moved from
**StarCaster's** Vercel project (whose answers carried
`x-site-handler: resolved`) to `spirality-tracker-page`, with Dane's word, by
Vercel's move call
(`npx vercel api /v1/projects/starcaster/domains/spirality.alphire.agency/move -X POST -F projectId=<spirality-tracker-page's id>`),
which takes the name off one project and puts it on the other in one step.
StarCaster's other names stayed. The steps below are kept for doing it again
(for another project's page) and for the undo. The move is outward-facing,
so it is done **by a hand-run session, with Dane's word**, never by a loop.

1. Check the route is on: `scripts/install_tracker_funnel.sh --status`
   ends in exit 0.
2. Make the forwarding project (once): from `sites/tracker-page`, run
   `npx vercel link` and create a new project, `spirality-tracker-page`,
   then `npx vercel deploy --prod`. Open the `*.vercel.app` address it
   prints: it shows the tracker's sign-in screen. (Done 2026-11-10: the
   project is `spirality-tracker-page`, at
   `https://spirality-tracker-page.vercel.app`. `link` also writes `.vercel/`
   and a short-lived token in `.env.local` into the folder; git ignores both,
   the CLI does not upload them, and `.env.local` can be deleted.)
3. In StarCaster's Vercel project, Settings → Domains, **remove**
   `spirality.alphire.agency`. The DNS record (`CNAME` to
   `cname.vercel-dns.com`) stays as it is; only which project answers moves.
4. In `spirality-tracker-page`, Settings → Domains, **add**
   `spirality.alphire.agency`. Vercel issues its certificate in a minute or
   two.
5. Check: `https://spirality.alphire.agency/` shows the sign-in screen;
   signed in, `https://spirality.alphire.agency/list/spirality` shows the
   Tasks page's List, and opening another page (Projects, a ticket) stays
   signed in. `curl -sI https://spirality.alphire.agency/me` answers 401 and
   no longer carries `x-site-handler`.
6. Open a pull request adding
   `"trackerPageUrl": "https://spirality.alphire.agency"` to
   `spirality.project.json`; once merged and the tracker restarted, invite
   and reset emails link to the name.

**The funnel watchdog** (SP-490). On 2026-12-02 the tracker and `tailscaled`
both ran, yet the public address answered nothing for 20 minutes; only
`tailscale down` then `up` fixed it. `scripts/funnel_watchdog.mjs` now runs on
every relay wake (every 10 minutes) for a project whose config sets
`trackerPublicUrl`, under its own limit (`RELAY_FUNNEL_LIMIT_SECONDS`, 300).
It checks that the tracker answers `401` at `127.0.0.1:<trackerPort>/me` and
that the outside address does too, through `trackerPageUrl` (not the `ts.net`
name, which can answer from inside the tailnet while Funnel's relays are
dead). A dead outside address is checked again after 20 seconds; still dead,
it reads the Mini's name from `tailscale status --json`, runs `down` then `up
--hostname=<that name>`, and checks until the address answers or 90 seconds
pass. At most one reconnect an hour. A reconnect that worked is one log line
and a plain note on the bus; one that did not, or a failed `down`/`up`, is one
`ALARM:` (texted), at most once every 6 hours, and says so. A tracker that
does not answer on the Mini is left alone. By hand:
`node scripts/funnel_watchdog.mjs --dry-run` prints what it would do and
runs and posts nothing.

**Undo:** remove the name from `spirality-tracker-page` and add it back to
StarCaster's project; nothing on the Mini changes. If the Funnel address
ever changes, change `trackerPublicUrl`, run
`node scripts/tracker_page_site.mjs`, and deploy the folder again.

**The hand-over email** goes out through Resend (Dane's choice,
2026-10-28) when a ticket enters one of his two statuses, **but only for a
project whose Hand-Over Email switch is on** (SP-488). The switch is a
checkbox on each project's Edit Project page, beside Alert Email, and it
starts off for every project: Dane reads the tracker's list through the day
and never the emails, which were using up the Resend credits, about 100 a
day by late November (Dane, SP-488, 2026-12-01: "make those emails
optional, defaulting to not sending"). A hand-over in a project with the
switch off sends no email and keeps none to send later; the hand-over text
and the bus alarm text below do not read the switch. The server reads two
names from the project's Doppler config when it starts: `RESEND_API_KEY`
(the service's key) and `TRACKER_NOTIFY_TO` (his address, the default for a
project with no alert email). With no key, or Doppler unreadable, the server
runs with the email off. Without `TRACKER_NOTIFY_TO`, only a switched-on
project with its own alert email gets one; one with neither gets none, said
once in the log. Its log says once at startup whether the email is on and
for which projects, by ticket prefix (`hand-over email: off for every
project (each project's Edit Project page turns it on).`). The reset and
invite emails need only the key and do not read the switch. After adding or
changing the names, restart the server so it
reads them again:
`kill $(lsof -nP -t -iTCP:<trackerPort> -sTCP:LISTEN)` (launchd starts it
again within seconds).
`npm run tracker:test-email` sends one test hand-over through the same code,
from a throwaway tracker in memory with its switch on, without touching the
real one; it needs `TRACKER_NOTIFY_TO`.

**Each project can have its own alert address** (SP-113). The Edit project
page has an "Alert email" and an "Alert phone" box. A hand-over on a project
with an alert email goes to that address; on one without, to
`TRACKER_NOTIFY_TO` as before. The log line says which of the two it used,
never the address itself. Only a person's sign-in sees the two boxes' values;
a loop's never does, and the Projects table never shows them. The phone is
kept in international form (`+18015550123`) for the hand-over text below.
One catch: while the email still goes
from Resend's shared sender (`TRACKER_NOTIFY_FROM` unset), Resend delivers
only to the Resend account's own address, so a project's alert email that is
any other address is refused by Resend (the log says `NOT sent`) until a
sending domain of our own is set up there.

**The hand-over text** (SP-114; Dane chose iMessage sent from the Mini, over
an SMS service or a push app) goes beside the email, to the ticket's
project's alert phone, through the Messages app on the Mac the tracker runs
on. No service, no key: Messages sends it as the Apple ID it is signed into.

- **A digest, not one text per ticket** (SP-675; Dane chose "every two
  hours, 8am to 8pm", 2026-12-22). A hand-over waits for the next digest
  time (8, 10, 12, 2, 4, 6 and 8 o'clock Mountain time), and one text per
  alert phone then lists every ticket that entered one of his two statuses
  since the last digest and is still in one. A ticket that left and came
  back between two digests is listed once; one already listed is not listed
  again while it stays waiting; nothing new means no text; an 11pm hand-over
  rolls into the 8am digest. Projects sharing a phone share one text, grouped
  by project name. More than 10 tickets: the first 10, then "and <n> more",
  and the rest go in the next digest. The page's waiting count and /my-move
  show a hand-over at once. The list is in memory, so at start it is rebuilt
  from the tickets now in his statuses. A failed digest never fails a move;
  it is logged as `hand-over digest NOT sent`, kept, and tried again after a
  minute, doubling up to half an hour. One log line per digest:
  `hand-over digest sent: <n> ticket(s) to the alert phone.` The email keeps
  its own rules (one per hand-over, off unless the project switches it on),
  and the `ALARM:` text never waits for a digest.
- **Its link opens on a phone.** The text links to the settings file's
  `trackerPageUrl` (`https://spirality.alphire.agency`), the same public
  address the invite and reset emails use, so it opens off the home network;
  a settings file with no `trackerPageUrl` falls back to `trackerUrl`. It
  never links to the Mini's own `127.0.0.1` address that Doppler gives the
  loops, nor to the `.local` name, which a phone off Wi-Fi cannot reach. The
  hand-over email's link is unchanged.
- **What it says:** `Waiting on you: <n> tickets`, each project's name
  with its `<id> <name>` lines under it, then one link to the phone page
  (`/mlist`). No status and no copy of the question: that is read on the page
  the link opens. Every text links only to `/mlist`, the `ALARM:` text from a
  Team chat ticket included.
- **How it is sent.** `osascript` runs a fixed AppleScript that takes the
  number and the text as arguments (`on run argv`); neither is ever pasted
  into the script, so nothing in a ticket name can become AppleScript. A send
  that takes longer than 30 seconds is stopped and counts as failed.
- **When it is off.** On a machine that is not a Mac or has no `osascript`,
  texts are off, said once when the server starts (`hand-over text: off.`).
  A project with no alert phone gets no text, said once in the log until it
  has one. The log names the ticket, never the number.
- **Proving it:** `npm run tracker:test-text -- --project <slug>` reads that
  project's alert phone from the running tracker (as the operator, through
  `TRACKER_TOKEN_OPERATOR` in Doppler, read from the project config's
  `dopplerOperatorConfig` (`dev_operator` for Spirality) since SP-465: a
  loop's sign-in is never shown the phone) and sends one test text through the same sender. Exit 0 once
  Messages accepted it, 1 with the reason.

**Setting up texts on the Mini, once (Dane's hand-offs).**

1. **An Apple login:** open Messages on the Mini and sign into an Apple ID
   that can send iMessages. If it is the same Apple ID as the phone being
   texted, a text to your own number can arrive silently, as a note to
   yourself, with no alert. A separate Apple ID for the Mini avoids that
   (your decision).
2. **Two clicks on the Mini's own screen** (not over SSH: a box shown there
   cannot be answered remotely, which is why a read of Messages over SSH on
   2026-11-04 timed out with `AppleEvent timed out (-1712)`). macOS asks each
   program separately before it may drive Messages:
   - Running `npm run tracker:test-text` in Terminal on the Mini asks
     **"“Terminal” wants access to control “Messages”"**. Click **Allow**.
   - The tracker server is a different program: launchd starts it as
     `node` (Homebrew's, `/opt/homebrew/bin/node`). Its first real hand-over
     asks **"“node” wants access to control “Messages”"**. Click **Allow**.
     Until then that send waits 30 seconds, is logged `NOT sent ... did not
     answer within 30 seconds`, and is tried again a minute later (the
     emails go on regardless).
   Homebrew's node is not signed by a developer, so macOS knows it by its
   exact build: after `brew upgrade node` the box can come back once.
   A click of **Don't Allow** is undone in System Settings → Privacy &
   Security → Automation, under `node` (or Terminal), by turning Messages on.

**A backup is made by SQLite itself**, not by copying the file: copying a
database while it is being written can catch it half-done. `VACUUM INTO`
reads the whole database at one moment while writes carry on, the copy is
checked with SQLite's own integrity check, and only a copy that passes is
given its dated name. A failed night says `backup FAILED` and why, and
leaves the older backups alone.

### Sign-ins

Every actor signs in with its own token, so the tracker records who really
made each move. The tokens live only in Doppler (project `spirality`, config
`dev`); this repository holds their names, never their values.

| Actor | Kind | Doppler secret | Used by |
|---|---|---|---|
| the operator (`operatorName`, "Dane") | human | `TRACKER_TOKEN_OPERATOR` | Dane, to sign in to the page |
| `loop-build` | machine | `TRACKER_TOKEN_LOOP_BUILD` | `scripts/loop_runner.sh loop-build` |
| `loop-review` | machine | `TRACKER_TOKEN_LOOP_REVIEW` | `scripts/loop_runner.sh loop-review` |
| `loop-intake` | machine | `TRACKER_TOKEN_LOOP_INTAKE` | `scripts/loop_runner.sh loop-intake` |
| `relay` | machine | `TRACKER_TOKEN_RELAY` | `scripts/run_relay.sh` |
| `hand-run` | machine | `TRACKER_TOKEN_HAND_RUN` | a session started by hand (no runner) |
| `app` | machine | `TRACKER_TOKEN_APP` | the project's live website: its bug reports become tickets and its alarms go to the bus (SP-279); the operator pastes the token into the website's host |

The list is `TRACKER_SEATS` in `scripts/lib/expectedSecrets.mjs`, so
`npm run doctor` reports each one as present or MISSING.

**A project's own lane.** A project that runs a lane of its own beside
these (WaveCenter's hand-off lane, say) names it in its project config's
`projectLanes` (`"projectLanes": ["loop-handoff"]`). Each name there is one
more machine seat, its secret built the same way the runner builds it
(`loop-handoff` → `TRACKER_TOKEN_LOOP_HANDOFF`): `tracker:signins create`
makes its actor and stores its token, `check` proves it, `npm run doctor`
lists it, and the door accepts it. A lane the config does not name has no
seat, and the door refuses its passes, saying to name it in
`projectLanes`. A name that is already a built-in seat (`loop-build`,
`relay`, `hand-run`, ...), or `name` (its secret would be
`TRACKER_TOKEN_NAME`, the runner's own variable), stops the config from
loading, naming the entry, so two lanes never share a token and one bad
entry never locks the built-in lanes out (`RESERVED_LANE_NAMES` in
`lib/projectConfig.mjs`). No project's lane names are written in
Spirality's code.

A runner never handles the token itself. It sets `TRACKER_TOKEN_NAME` to
the secret's **name** (`loop_runner.sh` derives it from the skill: `loop-build`
→ `TRACKER_TOKEN_LOOP_BUILD`), and the door reads that secret inside its own
`doppler run`. The value never enters the loop session's environment or its
log. Only the machine seats can be named: the door refuses
`TRACKER_TOKEN_OPERATOR` (or any other name), so no loop can sign in as the
operator. Nor can a loop read it (SP-465): it lives in its own Doppler
config, the project config's `dopplerOperatorConfig` (`dev_operator`), and
each lane pass reaches Doppler with a service token that reads the lanes'
`dopplerConfig` alone (`dopplerLaneTokenFile`, handed to the pass as
`DOPPLER_TOKEN` by `loop_runner.sh`). `bash scripts/move_operator_token.sh`
put it there; `npm run tracker:signins` writes and checks it there. The
wall stops at the Mac's own user: a pass that unset `DOPPLER_TOKEN` would
fall back to the machine's own Doppler login, which the lane hook refuses
by name but cannot prevent; closing that needs the lanes to run as a user
of their own. Only Spirality's own lanes get the scoped token so far:
another project's lanes run on the machine's login and say
`LANE DOPPLER NOT SCOPED` in their log every pass
(docs/ONBOARDING_A_PROJECT.md). A session started by hand (the switch session, a debugging
session) names none and signs in as `hand-run`, its own machine seat, so
the tracker shows its moves apart from the loops' and never as the operator's.
Until the switch-over, Spirality's `tracker` is still `clickup`, so none of
this is read yet.

Making them, once, **on the Mini**, the machine the tracker runs on (it uses
the database at `trackerDataDir`). Doppler is shared by every machine, but
the database is the Mini's alone, so both commands belong there:

```bash
npm run tracker:signins -- create --name Spirality
npm run tracker:signins -- check
```

Run anywhere else, `create` changes nothing. With no database at
`trackerDataDir` it stops before touching anything:

```
There is no tracker database at /Users/<you>/spirality-tracker/tracker.db, so this is not the machine the tracker runs on. Nothing was made or written. Run it on the machine the tracker runs on (mac-mini.local). ...
```

With some other database there, it proves each token at the tracker
before Doppler sees it. "The tracker" is found from the network address in
the project config **file** (`trackerUrl`, `http://mac-mini.local:4180`),
never from Doppler's same-machine `TRACKER_URL` override, which would ask
whatever tracker runs on the machine at hand (a test one on a laptop, say).
On the machine that address names, it is asked at `127.0.0.1` on the same
port, because Node cannot look up the machine's own `.local` name (#28);
anywhere else, by that name. The first line says which:

```
tokens asked of: the tracker at http://127.0.0.1:4180 (this machine is mac-mini.local, where it runs)
```

A new token the tracker does not know is revoked on the spot, nothing is
written to Doppler, and no later seat is tried:

```
TRACKER_TOKEN_OPERATOR: REFUSED. Actor 1 ("Dane") was given a new token here, but the tracker at http://127.0.0.1:4180 answered 401, not "Dane" (human): this database is not the one the tracker at http://127.0.0.1:4180 serves. Run this on the machine the tracker runs on (mac-mini.local). Nothing was written to Doppler; the new token is revoked.
```

Tokens already in Doppler that work at the tracker but not in this
database mean the same thing: the wrong database, so it changes nothing and
says to **keep** them (only a token dead both here and at the tracker is
called stale, with "remove that secret in Doppler"):

```
TRACKER_TOKEN_OPERATOR: WRONG. Doppler's token signs in as "Dane" at the tracker at http://127.0.0.1:4180, so it is good, but not in this database: this database is not the one the tracker at http://127.0.0.1:4180 serves. Run this on the machine the tracker runs on (mac-mini.local). Nothing changed; keep that secret.
TRACKER_TOKEN_LOOP_BUILD: NOT tried, because of the seat above. Nothing changed.
```

A tracker that is down or failing (no answer, or a 5xx) is reported as
exactly that ("did not answer ..., so no token can be proven. Run it again
once the tracker is up"), never as the wrong machine.

`check` asks the tracker itself, the same way, so a token that only works
against some other machine's database is called WRONG. `check --local`
asks a private server on this machine's database instead, which says
nothing about the tracker everyone uses. The first-ever setup, before the
tracker has run anywhere, gives `create --new-database`: that makes the
database and proves the tokens against a private server on it, and says so.

`create` makes each actor (with `tracker/admin.mjs`'s store calls), puts each
token straight into Doppler, reads it back from Doppler, records the
operator's actor as the one the history import (`tracker/import.mjs`) stands
for his ClickUp seat, then makes the `spirality` project with the operator as
its operator and the config's `trackerPrefix` as its ticket prefix (`--prefix`
may be given, but must match). Without that record, the import would make a
second operator and file all of his history under it; the import now refuses
a project whose operator is not the one his seat maps to. Running `create`
again finishes what a failed run left, records that mapping on a database
made before it existed, and never replaces a working token. `check`
asks the tracker `GET /me` with each token and expects that actor's own name back. To
replace a lost or leaked token, delete that secret in Doppler and run
`create` again: the same actor gets a new token, and the old one stops
signing in.

**A person's password, by email.** A person sets a password from an emailed
link: `<trackerUrl>/set-password?link=<token>`, a page that needs no
sign-in. It shows the email the link is for (read-only), asks for the
password twice (and a name, for an invite), and once saved says "Password
set. Sign in at <tracker address>." The same link a second time, or an
expired or unknown one, says which in plain words and saves nothing.
Once set, the password signs in on the page (`POST /signin` above); a
forgotten one is reset from the page's "Forgot password?".

Dane's first link comes from a command a session runs **on the Mini**, so
his existing actor, and all his history, becomes his account:

```bash
npm run tracker:account -- setup-link --actor <id> --email <address>
```

It refuses a machine actor, an email another person holds, a missing
`RESEND_API_KEY`, or a config file with no `trackerUrl`, each with its
reason, and sends nothing. Otherwise it makes a 7-day `setup` link, emails it
through Resend (the hand-over email's sender; `TRACKER_NOTIFY_FROM` if set),
titled "Set your <project name> password", and prints one line:

```
sent to dane@example.com, good for 7 days
```

A send Resend refuses prints `NOT sent to <address>: <Resend's answer>`
and withdraws the link, so no usable link is left behind. The link's
address is the config **file's** `trackerUrl`, never Doppler's
same-machine `TRACKER_URL` override, which would not open from another
computer. Neither the link's token nor a password is ever printed or logged.
Resend's shared sender delivers only to the Resend account's own address
until a domain is set up there, so for now this reaches Dane and nobody
else. `node tracker/demo.mjs` prints a throwaway email and password to sign
in with and a set-password link for the test operator, for trying the page;
its "Forgot password?" prints the reset email instead of sending it, and
an invite from its Users page prints the invite email and then
`Invite link for <email>: <link>`.

**Inviting someone new.** A person signed in invites them from the Users
page (`POST /invites` above). The email, titled "<inviter> invited you to
the <project name> tracker", carries a 7-day `invite` link to the same
set-password page, which asks for their name as well as a password; once
saved they sign in like anyone else. Nobody can register without an
invite. Until Resend has a domain set up, its shared sender delivers only
to the Resend account's own address, so an invite to anyone else is refused
by Resend: the page says the email did not go out, and no invite is left.

### Delegate sign-ins

A **delegate** is a machine sign-in that acts *for* one named person (Phoebe
for Dane) without ever holding that person's password. It has its own actor
id, so every filing and comment it makes is recorded under that id, never the
person's: what Dane decided and what Phoebe did stay apart. Because its
comments are not his, the relay's merge and "go" rules, which read the
author's id, never treat one as his answer. Nor is it a loop: a thread
reports its comments' author kind as `delegate`, never `machine`, so a
"PR opened:" or "REVIEW: PASSED" line it writes carries none of the loop's
authority (the relay trusts those lines only from a machine author).

It may do only the actions on its allowed list, four for now. Any other
call gets 403 `delegate-not-allowed`, naming the action, before anything is
read or written (it is an allow list: a call nobody named is refused):

- `read`: list a project's tickets or board, read a ticket and its thread
  (`GET /me`, `/projects`, `/projects/<slug>/tickets`, `/projects/<slug>/board`,
  `/tickets/<id>`, `/tickets/<id>/thread`);
- `file`: file a ticket in a project (`POST /projects/<slug>/tickets`), which
  **always lands in Requested** whatever status the body names, so nothing
  reaches the build lane without intake and the operator's own "go";
- `comment`: comment on a ticket (`POST /tickets/<id>/comments`);
- `setup`: read a project's setup, save a project's answers (the same form
  and checks as the page; allowed until the sign-ins step is done, so a
  delegate may also rewrite answers Dane saved earlier) and start its
  run (`GET /setup`, `GET /setup/<slug>`, `GET /setup/fields`, `PUT
  /setup/<slug>`, `POST /setup/<slug>/start`). The person it acts for must be
  an admin; a loop sign-in never may. `POST /setup/<slug>/start` runs the
  onboarding wizard for that slug with `--no-prompt`, from the tracker's own
  folder, in the background, and answers 202 at once with the setup page's
  address. The run stops, as `--no-prompt` always does, at every step that is
  Dane's (the sign-ins, a cost approval, the domain records, the merge); the
  state file says which, and the setup page lists it. Only one run per slug
  at a time, whoever started it: the wizard itself takes a lock,
  `<logDir>/onboard/<slug>.lock`, so a start from a Terminal and a start from
  the button or Phoebe can never both run. A start while one is going is 409
  `already-running`, naming the step (a lock whose process is no longer this
  project's wizard, by its command line, is stale and ignored; the lock is
  made exclusively, so two starts in one moment cannot both take it). A
  setup that is already finished is 409 `already-finished`: a run begins from a
  fresh state and would unfinish it. A slug that is not a slug or is a reserved word (`fields`, `new`,
  `start`, `answers`) is 400, and a project with no saved answers is 409
  `no-answers`, before anything runs. The run is recorded in
  `<logDir>/onboard/<slug>.run.json` (process id, time, and who started it:
  the delegate by its own name and the person it acts for), the wizard's
  output in `<logDir>/onboard/<slug>.run.log`, and how the run ended (exit
  code, time) is added to the record by the wizard itself, so a run that
  outlives a restart of the tracker is still recorded (a record with no end
  whose process is gone shows as ended, how not known; the box goes when a
  later run moves the state file on). A run that ends with an error shows on
  the setup page with the end of its log; a start whose record or log cannot
  be written starts nothing.
  The same call serves the Start Setup button on the setup page.

A delegate never signs in to the page, and may not say "go" on a ticket in
`Needs your input` or change any ticket.

Make one on the Mini, and cancel it, with the admin script (`TRACKER_DB` set):

```
node tracker/admin.mjs create-actor --kind machine --name Phoebe --acts-for <person's actor id> --allow read,file,comment
node tracker/admin.mjs revoke-token --actor <actor id>
```

To give Phoebe `setup` as well, Dane runs this on the Mini (the loop never
does) and puts the new token in Phoebe's own Doppler project, then runs
`revoke-token` on the old actor:

```
node tracker/admin.mjs create-actor --kind machine --name Phoebe --acts-for <Dane's actor id> --allow read,file,comment,setup
```

`--acts-for` must name a person (not a machine) and `--allow` only the
actions above; anything else is refused and nothing is made. The token is
printed once, alone on stdout; it goes in the delegate's own Doppler project
(Phoebe's), never a repository or log. `revoke-token` cancels that one
actor's token and changes nothing else.

### Checking it

```bash
./scripts/install_loop_runner.sh --status
```

The `tracker` section should say `loaded: yes` with a number (the running
process) and `answers: yes`. The `tracker-backup` section should say
`loaded: yes`, a `runs:` line naming `scripts/run_backup.sh`, how many backups
there are, and the last night's line. A `runs:` line that says `OUT OF DATE`
means the plist on the machine predates the installer: a change to a plist in
the installer reaches a machine only when the installer is run there, so
`--status` says so (SP-498, after the 12/1 outage).

To make a backup now instead of waiting for the night:

```bash
launchctl kickstart gui/$(id -u)/com.spirality.tracker-backup
```

### Restoring a backup

1. Stop the server, or launchd will restart it mid-restore:
   `launchctl bootout gui/$(id -u)/com.spirality.tracker`
2. Set the current database aside rather than deleting it:
   `mv ~/spirality-tracker/tracker.db ~/spirality-tracker/tracker.db.before-restore`
   and the same for its `-wal` and `-shm` files, if present.
3. Copy the backup in:
   `cp ~/spirality-tracker/backups/tracker-YYYY-MM-DD.db ~/spirality-tracker/tracker.db`
4. Start it again (this touches only the tracker, not the loop lanes):
   `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.spirality.tracker.plist`,
   then `./scripts/install_loop_runner.sh --status` to see `answers: yes`.

Anything written after that backup was made is not in it; the set-aside file
still has it.

## Switching a project over

The same steps for every project; only the values come from its project
config (`spirality.project.json` for Spirality). Each step says what a good
result looks like. Stop at the first one that does not look like that.

**Who runs it.** A hand-run session (Claude in a terminal, or Dane) on the
Mini, from the project's main checkout on `main`. **Never a loop session**:
a loop pass runs inside the lanes step 1 stops, and would cut itself off
mid-pass. The one step that is Dane's is the merge in step 6.

**With the setup wizard.** A project that runs its own older copy of the
loop (WaveCenter, StarCaster) is moved by `npm run onboard -- --project
<slug>` instead of by hand (SP-159): its answers name its Loop Queue list
(asked in the Terminal, or on the setup page's answers form),
and the wizard runs steps 1, 4 and 5 below itself, as its `stop`,
`snapshot`, `import` and `switch-check` steps, after the sign-ins (step 3)
and before its setup pull request opens. That pull request is the switch
PR, and Dane's merge phrase on its setup ticket is step 6. Step 7 comes
before the merge there, as for every project the wizard sets up: its lanes
step installs the new lanes from the setup branch, already on the tracker,
once the import and the check are done. Step 2 is not needed: the tracker
already runs as a service on the Mini. How it finds the lanes and which settings the
scripts read: [ONBOARDING_A_PROJECT.md, "A project already on
ClickUp"](ONBOARDING_A_PROJECT.md#a-project-already-on-clickup-wavecenter-starcaster).

The setup page (`/setup/<slug>`) opens with "Your Steps", the wizard's list of what
is Dane's, each row with a link to the exact page; where the list comes from
is in [ONBOARDING_A_PROJECT.md, section
10](ONBOARDING_A_PROJECT.md#10-your-steps-the-list-of-what-is-danes).

**Before the day.** A small pull request (the "switch PR") is open and green,
not merged. It changes the project config, and only that, plus the
"where tickets live" wording in `CLAUDE.md` and the skills:

```json
"tracker": "api",
"trackerUrl": "http://<the Mini's network name>.local:<trackerPort>",
"trackerApiUrl": "http://127.0.0.1:<trackerPort>",
"operatorUserId": "<the operator's tracker actor id>",
"machineUserId": "<loop-build's tracker actor id>"
```

`scutil --get LocalHostName` prints the Mini's network name (Spirality:
`mac-mini`, so `http://mac-mini.local:4180`); Dane's browser uses this
address, and the hand-over email links to it.

`trackerApiUrl` is the address the loops themselves call: the door, so
every runner and the relay. On the Mini it is the Mini's own address,
`127.0.0.1`, because Node on the Mini cannot look up the Mini's own
`.local` name (`getaddrinfo` answers "not known"; only `ping` and `curl`
find it). Spirality learned this the hard way: after its switch every loop
and relay pass failed with "fetch failed" until a `TRACKER_URL` value in
Doppler patched it. Left out, `trackerApiUrl` is `trackerUrl`.

The actor ids are the ones `npm run tracker:signins -- check` prints
(Spirality: the operator is actor 1, `loop-build` actor 2). With the
tracker, the operator id is who a hand-over is assigned to, and the machine
id is only used to refuse assigning a ticket to the machine.

The import (step 4) must run **before** the switch PR merges: it reads the
ClickUp seat ids the config holds until then.

### The steps

1. **Stop the loops.** First wait until no pass is in flight:
   `./scripts/install_loop_runner.sh --status` shows no lock held, and
   `npm run clickup -- queue` shows no ticket in `Building`. Then:

   ```bash
   ./scripts/install_loop_runner.sh --uninstall
   ./scripts/install_loop_runner.sh --status
   ```

   Good: every job says `loaded: no`. From here until step 7 nothing writes
   to ClickUp's Loop Queue, so what is imported is what the loops left.

2. **Start the tracker by hand**, in a second terminal tab, against the real
   database (it runs as a service from step 7 on):

   ```bash
   TRACKER_DB=<trackerDataDir>/tracker.db TRACKER_PORT=<trackerPort> TRACKER_HOST=<trackerHost> \
     node --disable-warning=ExperimentalWarning tracker/server.mjs
   ```

   Good: `tracker listening on http://...`. Leave it running.

3. **Make sure the sign-ins are whole:**

   ```bash
   npm run tracker:signins -- create --name <project name>
   ```

   Good: each seat `already signs in ... left alone`, and the operator's
   line says his ClickUp seat `now maps` or `already maps` to his actor. A
   database made before that mapping existed gets it here; without it, the
   import refuses to run rather than file his history under a second
   operator.

4. **Save a full copy of ClickUp, then import the queue.** The importer
   carries tickets, comments and replies across, not attachments (Dane's
   screenshots), time in each status, custom fields or the raw records. So
   first save everything, once, on the Mini, a dry run first:

   ```bash
   npm run tracker:snapshot -- --dry-run
   npm run tracker:snapshot
   ```

   It saves the config's Loop Queue list, plus any `--list <id>` given (one
   per extra list worth keeping). The only extra list worth keeping is
   StarCaster's alarm list (the bus, SP-24). StarCaster's Dev Backlog and
   its client lists (Marinoff & Associates, Delray Beach Tennis Center) are
   neither saved nor imported: Dane, 2026-11-08, *"StarCaster's other lists
   can all go away."* Nothing in ClickUp is deleted; ClickUp stays as the
   archive. A project whose config already names no
   ClickUp list (`loopQueueListId` all zeros, as Spirality's has been since
   its list became a read-only archive) saves only the `--list` ids, and
   refuses with a plain reason when none is given:
   `npm run tracker:snapshot -- --dry-run --list 901418065068`. The copy goes
   into
   `<trackerDataDir>/clickup-archive/<projectSlug>-<date>/` and packs it into
   `<trackerDataDir>/backups/clickup-archive-<projectSlug>-<date>.tar.gz`,
   which the nightly backup never prunes. It only reads ClickUp. Good: every
   line under `Compared with ClickUp:` says `OK`, and `Snapshot saved:`.
   A `DIFFERS` line (exit 3) names a count that does not match what ClickUp
   reports; a failed read or download stops it with exit 1 and leaves no
   snapshot, and running it again starts a fresh, complete copy. It takes a
   while (several requests a ticket, within ClickUp's per-minute limit).

   Then the import, a dry run first, then the real one:

   ```bash
   npm run tracker:import -- --db <trackerDataDir>/tracker.db --dry-run
   npm run tracker:import -- --db <trackerDataDir>/tracker.db
   ```

   Good: `Import finished.`, nothing refused. A run that stops part way is
   safe to run again; it carries on. A run again also brings an imported
   ticket up to date when ClickUp changed it since (counted `updated`),
   unless it was changed in the tracker too: that one is refused by name.

5. **Check it is safe to switch:**

   ```bash
   npm run tracker:switch-check
   ```

   It writes nothing, anywhere. Good: every line `OK` and `Safe to switch.`,
   exit 0. `loops' address` fetches the tracker with Node, as the loops do
   (not `curl`, which finds names Node cannot); a `NOT OK` there names the
   address to put in `trackerApiUrl`. In particular `queues match` says
   every ticket is in both with the same status, so the import counts match
   ClickUp's. A
   `STATUS DIFFERS` line means a ticket moved after it was imported (the
   importer adds new tickets and comments on a re-run but does not refresh
   one it already has): move that ticket in the tracker to ClickUp's status,
   by hand, then check again. A `NOT YET IMPORTED` line under
   `dry-run import` means something reached ClickUp after the import (a
   comment, say, which leaves the statuses matching): run the real import
   again (step 4), then check again.

6. **Dane merges the switch PR.** His word, as for every merge. Then bring
   the checkout up to date: `git pull` on `main`.

7. **Start everything again**, now on the tracker. Stop the hand-started
   server first (Ctrl-C in its tab), then:

   ```bash
   ./scripts/install_loop_runner.sh
   ./scripts/install_loop_runner.sh --status
   ```

   Good: the lanes, the relay, the tracker and its backup all
   `loaded: yes`, and the tracker `answers: yes`.

8. **Check the loops see the same queue.** `npm run clickup --` now talks to
   the tracker:

   ```bash
   npm run clickup -- queue
   npm run clickup -- waiting
   ```

   Good: `queue` lists the same open tickets ClickUp's Loop Queue showed at
   step 1, with tracker ids (`SP-12`); `waiting` lists the same tickets as
   the page's "Waiting on you" at `trackerUrl`. After the next relay pass
   (ten minutes), its log (`<logDir>/<projectSlug>-relay.log`) ends with a
   pass that read the tracker without errors.

### The week side by side

ClickUp's Loop Queue is left exactly as it was at step 1 and is not written
to: every loop, and Dane, works in the tracker. ClickUp is the record to
compare against if anything looks wrong. Making the list read-only, and
letting ClickUp go, comes after the week (below).

### After the week

When the operator says the week went well (Spirality: Dane's go on
2026-11-08, on SP-22), the ClickUp list becomes a read-only archive. One
pull request sets the project config's three ClickUp ids to `"0"`:

```json
"workspaceId": "0",
"spaceId": "0",
"loopQueueListId": "0",
```

With `tracker` `"api"` and no ClickUp list, nothing in the project reads
ClickUp: the door talks only to the tracker, `npm run doctor` stops asking
for `CLICKUP_API_TOKEN`, and `tracker:import` and `tracker:switch-check`
refuse at once, saying the project names no ClickUp list. The list itself is
not deleted and nothing writes to it. Spirality's archive is list
`901418065068` in space `90146476540`, workspace `90141423066`; write the
old ids down here for each project, because the config no longer holds them.

**Old ClickUp links.** Pull requests, comments and `Waits on:` lines written
before the switch name ClickUp ids (`86bctjbc3`, or
`https://app.clickup.com/t/86bctjbc3`). The importer recorded every one it
copied in its id map (`imported_ids` in the tracker database), and one
read-only command reads it:

```bash
npm run tracker:old-id -- 86bctjbc3 https://app.clickup.com/t/86bcudhyj
# 86bctjbc3	SP-21	http://mac-mini.local:4180/t/SP-21
# 86bcudhyj	SP-31	http://mac-mini.local:4180/t/SP-31
```

It opens the database read-only (`TRACKER_DB`, else the config's
`trackerDataDir`), never talks to ClickUp, and prints `not imported` for an
id the importer never saw. Exit 0 every id found, 3 some were not, 1 the map
could not be read.

### Switching back

The switch is one config change, so going back is too, done the same way:
stop the loops (step 1), a pull request that sets `tracker` back to
`"clickup"` and the ids back to the ClickUp seats (after the week, the
ClickUp list ids too, from "After the week"), Dane's merge, start the
loops (step 7). Anything done in the tracker during the week stays in the
tracker and is not copied back to ClickUp; a ticket moved there is moved by
hand in ClickUp.

## Tickets as data (StarCaster's scheduled checks)

Seven of StarCaster's scheduled checks (throughput, stale-ready,
stale-answer, pipeline-pulse, sql:unapplied, broken-links and the
heartbeat's roll call) and its review-gate workflow read the Loop Queue
straight from ClickUp's API. After the switch nothing writes that list, so
they would report on nothing. Their one way in is the door (SP-205):

```bash
npm run clickup -- tickets --json                          # every open ticket, as JSON
npm run clickup -- tickets --json --include-closed         # Live tickets too
npm run clickup -- tickets --json --comments               # each ticket's top-level comments too
npm run clickup -- tickets --json --project starcaster-bus --include-closed   # another project the sign-in can see
```

It prints one JSON list, one object per ticket, in filing order:

| Field | What it holds |
|---|---|
| `id`, `name` | `SP-12`, the ticket's name |
| `status` | as `queue` prints it: `queued`, `in review`, `needs your input`, ... |
| `priority` | `urgent`, `high`, `normal`, `low`, or `null` |
| `tags` | a list of tag names |
| `created`, `updated` | ISO times, in UTC |
| `statusSince` | when it entered its current status (ISO, UTC): its newest status move in the ticket's history, or its filing when it never moved |
| `comments` | with `--comments` only: `{ id, author: { id, name }, by, at, text }` per top-level comment, oldest first; `by` is `operator` when the author is the project's operator seat, else `machine`; `text` exactly as stored, machine stamp included |

It writes nothing. Every read has to come back: when the list, any ticket's
history or any ticket's comments cannot be read, it prints nothing on
standard output and exits 1 naming each read that failed, so a check never
counts half the queue as the whole of it. The shape lives in
`lib/ticketsJson.js`, with its tests. Moving StarCaster's checks onto it is
StarCaster's own pull request.

## What the paid API key has spent

`npm run clickup -- paid-api-spend` (SP-890) answers one question for a lane's
sign-in: may it spend on the pay-per-use Claude API key? It prints one line:

| Line | Meaning |
|---|---|
| `open <today> <month> <limit>` | today's spend is under the limit |
| `closed <seconds> <today> <month> <limit>` | at or over it; `<seconds>` is how long until midnight Mountain time |

The figures are dollars, added up over **every** project, because the projects
share one key. When the tracker cannot say, the command exits 1 and prints
nothing on standard output, and the key must not be used.

They are estimates, not Anthropic's bill. A pass on the key is recorded on the
API Usage report under the reserved account name `paid_api`, and
`lib/paidApiSpend.js` prices its tokens from a table of Anthropic's list prices
that carries the date it was read. Where a row leaves a doubt the dearer rate
is used, and a model missing from the table is priced at the dearest one in it
and named. A row is written after its pass ends and counts on the day the pass
started, so passes already running can end a day over the limit. The spend
limit set in the Claude Console is the real backstop.

The limit is **Daily API Limit ($)** under Settings > Pipeline Controls > Paid
API Key: whole dollars from 0 to 1,000, 50 by default, 0 for no paid use. Only
the tracker's home project has it, and only its operator can change it. The
route behind the command is `GET /paid-api-spend`, which answers totals only.

## The paid API key's row and switch

The AI Account table (`GET /projects/:slug/ai-accounts`) carries one more row,
`paid_api` ("Paid API Key"), once `CLAUDE_PAID_API_KEY` is stored in Doppler,
and a top-level `paid` object: `{ stored, on }`, with Doppler's project and
config added for the operator only (the page says where to save the key).
The row's `paid` holds the dollars spent today and this month, the daily limit,
and whether the loops use the key now. No key value is ever in an answer.

`POST /projects/:slug/paid-api` is the operator's press on that row: the home
project only, 403 for anyone but its operator signed in as a person. It is
refused with 409, changing nothing, when no key is stored (`no-paid-key`),
while a plan account has quota (`plan-has-quota`) or while the daily limit is
reached (`limit-reached`). Otherwise it sets `CLAUDE_PAID_API` to `on` in
Doppler, reads it back, wakes the lanes and answers `{ on: true, woke }`. It is
the only way the key is switched on. Switching to a plan account
(`POST /projects/:slug/claude-account`) takes `CLAUDE_PAID_API` away again,
read back, and `paid_api` is refused as a plan account's name. While the key
is on, the tracker checks every 15 minutes each plan account whose out time
has ended and switches the key off when one reads under the usage cutoff.

## Stage counts (StarCaster's weekly report)

StarCaster's Monday report (`scripts/weekly_report.mjs`) draws the pipeline
from one command, which the door answers in the same shape StarCaster's own
door printed, so the report reads it unchanged (SP-206):

```bash
npm run clickup -- stage-counts --since 2026-11-03 --until 2026-11-09     # this project
npm run clickup -- stage-counts --list <id> --since <date> --until <date>  # StarCaster's spelling: --list is --project
```

It prints one JSON object:

| Field | What it holds |
|---|---|
| `list` | the project (or list) it read, as given |
| `total` | every ticket, Live included |
| `byStatus` | tickets in each status now, keyed in lower case (`in review`); all eight are there, zero or not |
| `since`, `until` | the window as given, or `null` |
| `closedInWindow` | tickets that shipped in the window: Live now, last moved to Live inside it, and not ended Won't do, Duplicate or Test; `null` without `--since` |
| `startedInWindow` | tickets filed in the window (only with `--since`) |
| `notFinishedInWindow` | tickets that moved to Live in the window but ended Won't do, Duplicate or Test, left out of `closedInWindow` (only with `--since`, SP-347) |
| `enteredInWindow` | for each of the eight statuses, how many tickets moved into it (or were filed in it) inside the window, from each ticket's history; a ticket that entered one twice counts once (only with `--since`) |

The window is whole days in UTC, `--since` from midnight to the end of
`--until`, as StarCaster's command read it. Shipped and filed are counted the
way the Reporting page's Task Productivity table counts Tasks started and
Tasks finished, so the figures match it
for the same days (its "Last 7 Days" is the seven days up to the moment it is
opened, so a window of whole days can differ by what moved at the edges). It
writes nothing. A bad date exits 2 before anything is read; when the list or
any ticket's history cannot be read it prints nothing and exits 1 naming each
one. On a ClickUp project there is no move-by-move history to read, so a
window exits 1 saying so. The counting lives in `lib/stageCounts.js`, with
its tests, one of which runs StarCaster's own reading code on the output.

## The bus (StarCaster's alarms)

StarCaster raises its alarms on **the bus**: a ClickUp chat channel (the
"party line"), which ClickUp refuses on the free plan, so every post lands on
a standing **Team chat** ticket instead, plus a second ClickUp list, **Agent
Response**, where the steward asks Dane things and the relay watches for his
replies. StarCaster cannot move to the tracker without a bus (SP-24).
Spirality's own bus is the Spirality project itself: `busProject` in
`spirality.project.json` is `spirality` (SP-359), so its relay's notices and
any `ALARM:` line land on the "Team chat" ticket in its own queue. That
ticket was SPBUS-1 in the older `spirality-bus` project (SP-281) and kept
its whole history when it moved; `/t/SPBUS-1` still opens it.

A project is normally **its own bus** (SP-356): `busProject` in its
project config is its own `projectSlug` (for example `starcaster`), so its
Team chat and other noticeboards sit in its own queue and the project list
holds one project, not two. The bus is then the queue's **noticeboard**
tickets only: the standing "Team chat" ticket, found by its name (the
oldest wins, so two machines that both created one still agree), and any
ticket tagged `noticeboard` (StarCaster's Pipeline pulse, Node roll call,
SQL waiting for you, Broken links on client sites, and the steward's
questions for Dane). Each sits in Live, which no loop claims from, and the
throughput watchdog leaves them out of its counts (`lib/loopNoticeboards.js`).
`bus-read` and the relay read only those tickets' comments, never a work
ticket's, so a word of Dane's on a work ticket is never taken for a stop
word.

A project set up before SP-356 may still name **a project of its own**,
`<slug>-bus`, as its bus (Spirality's was `spirality-bus` until SP-359).
There every ticket is the bus, as before, and no loop claims from it because the build and review lanes read `projectSlug` only.
Either way each comment carries its author's own actor, so "only Dane's
words" is read off the comment, not guessed from a stamp.

```bash
echo "the heartbeat stopped at 09:10" | npm run clickup -- bus-post --body-file -   # one comment, read back
npm run clickup -- bus-read --operator --since 2026-11-09T16:00:00Z                  # Dane's words since then
```

`bus-post` creates the Team chat ticket the first time, in Live and tagged
`noticeboard` (saving the tag on the project first if it is missing), and
exits 1 saying so on any write it could not read back, the status and the
tag included; there is no plan limit to fall back
from. Each post opens with `**From <machine>** · <time>`, the time in
Mountain time, because that header is what Dane reads on the page.
`bus-read` prints one tab-separated line per comment, oldest first, for a
script to read: time (ISO, in UTC, so it can go straight back in as
`--since`), ticket, `operator` or `machine`, author, first line. A ticket
whose comments cannot be read is named on its own line and the read carries
on with the rest, then exits 1, so one bad ticket never hides Dane's stop
word on Team chat. It reads top-level comments only: the tracker's comment
list leaves threaded replies out, and the page cannot post a reply today, so
nothing is missed yet; a reply feature on the page would need `bus-read`
taught to follow it.

A steward question is two commands: `task --list <busProject> --status
Live --tags noticeboard` files it where no loop claims it (in the project's
own queue the default, Queued, is claimable, so `task` refuses a
`noticeboard` ticket in any status but Live); then `ask --task <id>
--status "Needs your input"` with the operator card is what puts it in
front of him. When he answers, the relay's hand-back sends a noticeboard
back to Live, not to Queued or Rework as it would a work ticket, and the
build lane never claims a noticeboard in any status, so his question never
becomes work. Setting it up for a project: the setup wizard does it when
its answers say the project has a bus (SP-204, `hasBus`): the settings file
it writes names the project itself as `busProject`, and its `bus` step
(`npm run tracker:bus`) makes no second project; it saves the
`noticeboard` tag on the project and checks every loop of the project sees
it
([ONBOARDING_A_PROJECT.md](ONBOARDING_A_PROJECT.md#a-project-with-a-bus-starcaster)).

Two of StarCaster's watchdogs are Spirality's own (SP-267), and the relay
runs both with `--check` on every wake (`scripts/lib/relay_watchdogs.sh`), a
failure logged by name and never stopping the relay. `npm run stale-ready`
names a ticket stuck in `Ready to launch`, and whose hands it needs: past 24
hours there, or 2 hours after the operator's merge word, with a red or
missing check, a merged pull request, or a green one still waiting on the
operator's word. `npm run stale-answer` names a `Needs your input` ticket the operator
answered more than 30 minutes ago that never moved. Each reads the tickets through
the door (`tickets --json --comments`), posts nothing unless `--check` is
given, and says each finding once per ticket per reason every 6 hours,
cleared when the ticket moves (stamps in `<logDir>/<slug>-ready-stale/` and
`<slug>-answer-stale/`). Neither posts while the Settings page has the
relay paused.

Every way StarCaster uses the bus today, and its tracker equivalent (the same
table is `BUS_USES` in `lib/trackerBus.js`, and a test holds the two
together):

| StarCaster today | In the tracker |
|---|---|
| Alarms and reports posted to the party line (`postBusMessage`, the `chat` command): heartbeat, throughput, report_job_failure, reconcile, stale_answer, stale_ready, checkout_currency, ai_keys_check, site_import_watch, unapplied_sql_watch, pulse_publish, weekly_report, repair | `npm run clickup -- bus-post --body-file -`: one comment on the bus's "Team chat" ticket, read back; made in Live and tagged `noticeboard` when missing, both read back. The heartbeat is Spirality's own (SP-266): the relay runs `npm run heartbeat -- --check` on every wake, which reads each lane's log and posts one `ALARM:` per lane that has gone quiet, at most once every 6 hours per lane, and one closing line when it runs again |
| Direct chat posts that skip `postBusMessage`: the pause switch's `announce` (pipeline.mjs), the review gate's `announceWaiver`, the reconciler's `postBus` | `bus-post`, the same one command |
| The relay's own notices (`postToBus` / `postOrSaveToBus`): merged, merge refused or deferred, stalled hand-off, auto-merge latched off, lane armed, "<operator> replied on ..." | The relay posts them itself, through the same read-back post as `bus-post`, when the project names a `busProject` (SP-207): one line for each merge it makes, each refusal and each conflict hand-off the first time it is written on the ticket (a quiet pass posts nothing), and the lanes' own notices (SP-202). A post that does not land is an UNCHECKED line and the pass exits 1; the merge is never undone or retried for it. A conflict hand-off still stuck a day later (or at once, with nothing filed to fix it) is said again, at most once a day: StarCaster's stall rule, without its "failed N times" alarm, because this relay's markers count reminders, not tries. Not carried over: the "replied on" relay, because the steward reads the operator's replies with `bus-read --operator` |
| The fallback when the party line refuses (`saveUndeliveredAlarm`): a comment on the "Team chat" ticket in the Loop Queue, created if missing, oldest wins | `bus-post` IS that ticket, in the bus project: there is no plan limit to fall back from, and a refused write exits 1 and says so |
| A relay receipt on the ticket a message was about (`deliverToBus` with a hand-back target) | `npm run clickup -- comment --task <id>`, unchanged |
| The steward filing a question for the operator as a ticket in the Agent Response list | Two commands, both needed: `npm run clickup -- task --list <busProject> --status Live --tags noticeboard` files it where no loop claims (Live; `task` refuses a `noticeboard` ticket in any other status, because in the project's own queue Queued is claimable, SP-356), then `ask --task <id> --status "Needs your input"` with the operator card puts it on the operator's Waiting on You list, and when the operator answers, the relay sends it back to Live, never to Queued or Rework (a noticeboard is not work, `handbackPlan` in lib/relayLane.js), and the build lane's `queue --claimable` and `claim` skip any noticeboard |
| Reading the party line for the operator's stop and resume words (`readBusSwitchSignals`) | `bus-read --operator`: only comments whose author is the operator's own actor, no machine-stamp guess |
| The relay watching Agent Response tickets ("pending response", "responding") for the operator's comments | `bus-read --operator --since <time>`, across every noticeboard ticket of the bus (the steward's questions carry the tag), or every ticket when the bus is a project of its own |
| `waiting` sweeping the Agent Response list for "what actually needs me?" | The page's Waiting on You list, which reads every project the operator is on, but shows only tickets in the operator's statuses: a steward question shows there once it has been through `ask`, never straight after `task` |
| The operator seeing a new post: the "Team chat" ticket puts itself in their ClickUp "Assigned to me" list | An alarm (a post whose message starts with `ALARM:`) is texted to the bus project's alert phone; every post, alarm or not, counts in the "New on the Bus" number in the page's header until the operator opens "Team chat" (SP-163, the operator's choice D) |

Which of those alarms are pipeline watchdogs that move into Spirality for
every project, and which stay in StarCaster: [WATCHDOGS.md](WATCHDOGS.md)
(SP-260).

Three of them are Spirality's own now (SP-268), each posting through
`bus-post`, read back, at most once every 6 hours per finding, with its
reminder stamps in `<logDir>/<slug>-watchdogs/`. `npm run throughput` says
whether the queue is getting shorter (tickets read through the door's
`tickets --json --include-closed`, a finished ticket's closure being when it
entered Live), an `ALARM:` when it is STALLED and a plain post when it
cannot take a reading. `npm run checkout:current` says whether the relay's
pull left the machine on `main`'s code (`current`, `behind, pulled`, or
`behind, could not pull:` and the files in the way), an `ALARM:` when not;
it never pulls. The relay runs both with `--check` on every wake. Every lane
runner calls `npm run report:failure` when a pass exits non-zero: one
`ALARM:` naming the lane, its exit and the end of its log. A failed post
exits non-zero and is logged; none of them ever changes the relay's verdict
or stops a lane ([WATCHDOGS.md](WATCHDOGS.md#running-the-moved-ones-by-hand)).

**How loud a post is** (SP-163; Dane chose D on 2026-11-09: "a text for
alarms only, plus the page count for everything else"):

- **An alarm is texted.** A post whose message (below the `**From …**`
  line) starts with `ALARM:` is sent as an iMessage from the Mini to the
  bus project's **alert phone**, the same channel as the hand-over text,
  without the `[machine]` stamp line the door adds to every loop comment. A
  failed text is tried again after a minute, doubling up to half an hour, on
  a timer of its own: alarms fire when the loops are quiet, so it never waits
  for the next write. A bus project with no alert phone gets no text, said
  once in the tracker's log; set one on its Edit project page. No email: Dane
  did not choose one.
- **Every post is counted.** The page's header shows how many posts on
  Team chat tickets Dane has not seen ("3 New on the Bus"), linking to the
  ticket. Opening the ticket marks them seen, for him only: a seen mark is
  per person, kept by the tracker, so it is the same on his phone and his
  desk. His own comments never count.

```bash
echo "ALARM: the heartbeat stopped at 09:10" | npm run clickup -- bus-post --body-file -   # texted
echo "weekly report: 12 merged" | npm run clickup -- bus-post --body-file -               # counted only
```

Switching StarCaster's scripts over to these commands is the next ticket.

## Decisions (Dane, 2026-10-26)

Dane agreed to all four recommendations:

- **It runs on the Mini**, reached from his desktop over the home network.
- **He hears about a hand-over** from the waiting count in the tab title and
  an email.
- **Its name is "the tracker".**
- **The order stands**: Spirality first with a week side by side, then
  WaveCenter, then StarCaster.

The options as they were put to him:

1. **Where it runs.** Recommendation: on the Mini, next to the loops, with
   the database file backed up nightly. The loops are already there, it
   costs nothing, and it keeps rule 8 (plain Node, nothing host-specific).
   Because he works only at his desktop, his browser reaches it over the
   home network; reaching it from outside waits for the phone layout. The
   alternative is a small hosted server, which costs a few dollars a month
   and is reachable anywhere, but adds a second place to keep running.
2. **How he hears about a hand-over.** ClickUp's notifications do this
   today, and the MVP must not leave him blind. Recommendation: the waiting
   count in the tab title, plus an email when a ticket enters one of his
   statuses. A desktop notification from the page is the alternative.
3. **Its name.** Working name: "the tracker".
4. **Go or no-go on the order above**: Spirality first, a week side by side,
   then the projects.

## The tickets

Filed with `loop-spec` in the Spirality Loop Queue, tag `tracker`, each one
pull request. They build in this order; each ticket's description names the
one before it.

1. The store: the five tables, the atomic guards, the events log, with tests.
2. The API over the store, with per-actor tokens.
3. The tracker seam in the door, with the ClickUp implementation behind it
   and no behaviour change.
4. The tracker implementation of the seam, passing the door's existing tests.
5. The importer, with the old-id map.
6. Dane's page (desktop): Waiting on you, the ticket, the reply box.
7. The board, the waiting count in the tab title, and the hand-over email.
8. Switch Spirality over, and the runbook for the week side by side.

### The tab icon badge

While tickets wait on the person signed in, the page draws the count (`9+` from
ten) in a round badge over the tab's icon, in the bell's colour (red, whatever
the count); with nothing waiting, or signed out, the plain
`/web/icon.png` shows. It updates with the tab title, on the same 60-second
beat. The badge is a canvas turned into a `data:` image, so the page's lock
allows `data:` for images (`img-src`) and nothing else.
