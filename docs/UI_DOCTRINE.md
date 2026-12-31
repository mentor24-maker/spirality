# UI doctrine: how the tracker page looks and reads

Alphire's projects share one look. StarCaster and Spirality's tracker page are
two of them, and a person moving between them should not have to learn two sets
of buttons. So the tracker follows the conventions StarCaster established for
its admin screens, with the values below, and Spirality's own rules (capital
letters, section 1) apply to both. Dane, 2026-11-15 (SP-318): *"I think it
makes sense to maintain style continuity between these two Alphire [projects], so
I think we should adopt all the style conventions established for Starcaster in
Spirality."*

Any change that adds or changes words or looks on the tracker page follows this
file. Rules about how the loop behaves are in [DOCTRINE.md](DOCTRINE.md).

**Where the rules come from.** StarCaster's admin-screen rules are in its
`docs/UI_RULES.md` (the master list, with its rule ids: L, D, W, C, T, R, S),
`docs/MODULE_UI_DOCTRINE.md` §2 and §3, the tokens in `src/css/_variables.css`,
and its `docs/DOCTRINE.md` §2, §5.31 and §5.35. Each rule below names its
StarCaster id, so a reader can find the incident behind it there. Rules about
StarCaster's Builder and its tenants' published pages are not adopted (section
11).

**A shared rule changes in Alphire UX first, then here (SP-760).** The shared
rulebook is the private Alphire UX repository; this file cites its rule numbers
and keeps only Spirality's own look and what Dane asked for by ticket. Where
the two disagree today, follow Alphire UX unless Dane asked for the difference;
section 12 lists those differences as exceptions.

**The tracker does not follow all of this yet.** Section 12 says where it
stands, rule by rule, and which ticket brings each gap into line. Until a gap
closes, new work follows this file, and does not copy the page's older patterns.

**A change to a shared rule reaches every project by a catch-up ticket
(SP-870).** Each project records the Alphire UX commit its copy matches
(`rulebookCommit` in `spirality.project.json`). When Alphire UX changes in a
file an app needs, the relay files one ticket in each project that is behind,
naming what changed, and a project with no version recorded gets one asking it
to record it. Doing that ticket brings the project's copy and its recorded
commit up together. A project with its own look meets a changed look rule and
does not copy the value. StarCaster and Spirality no longer copy rule changes
to each other: both take them from Alphire UX.

---

## 1. Capital letters on the page

Dane chose this on SP-138, "Make formatting consistent. Establish style
conventions doc" (2026-11-05): **Title Case** for the words that name a thing
you click or a part of the page. On 2026-11-15 (SP-318) he extended it to form
field labels, in both projects. `npm run verify` checks the rule
(`tracker/style.test.mjs`), so a label that breaks it fails the pull request.

### 1.1 What is in Title Case

- **Buttons**, including the words a button changes to for a moment
  ("Copied", "Not Copied"): "Add Project", "Add Comment", "Save Password",
  "Send Invite", "Sign Out".
- **Links drawn as buttons** (`<a class="button">`): "Set Up a Project".
- **The tooltip of an icon button or icon link**, which is its name for
  screen readers too: "View Project", "Delete Ticket", "Open Pull Request on
  GitHub".
- **Headings** (`<h1>` to `<h6>`): "Waiting on You", "Tickets by Status",
  "Copy to Another Project", "Some Answers Are Missing".
- **Toggles** that open a panel (`<summary>`): "Change This Ticket",
  "Details".
- **Table column headings** (`<th>`), including the Reporting page's ranges:
  "Last Change", "Ticket Prefix", "Assigned To", "Last 7 Days".
- **Tabs and view switches**: "List", "Lanes", "Console", the Settings tabs.
- **Form field labels**, the words that name a box, a list or a switch: "Reply
  as Dane", "Invite Someone", "Ticket Prefix". (SP-318; until then they were
  written as sentences. Checked since SP-325, which moved the rest of a
  sentence label into a hint under the box: the setup form shows "Project
  Name" with the wizard's question under it.)
- **The tab title and the trail at the top of the page**, which repeat the
  page's heading: "Set Up a Project · Tracker".

### 1.2 What stays as it is written

- **Sentences**: help text, notes under a button, error messages, the text
  shown inside an empty box (a placeholder), the "nobody" and "none"
  placeholders. They are sentences, so they take sentence case.
- **Plain links inside text** ("Back to Projects", "Fill in the answers").
- **The eight status names**: `Requested`, `Rework`, `Queued`, `Building`,
  `In review`, `Needs your input`, `Ready to launch`, `Live`. The loops read
  and write them exactly as `docs/LOOP_CONTRACT.md` spells them, so the page
  shows them that way too, even where they sit in a heading.
- **Names**: a project's or a person's name, a ticket's title, GitHub, SP-12.
- **Emails and texts** the tracker sends ("Waiting on you: …"): those are
  messages, not page labels.

### 1.3 The rule, word by word

1. Capitalise the **first word**, and the first word after a colon or an
   opening bracket: "Your Move (A Decision): Merge the Setup".
2. Capitalise **every other word**, except these small words, which stay
   lower case in the middle of a title: a, an, the; and, but, or, nor, for,
   so, yet; as, at, by, in, of, on, to, up, via, per, vs, with, from, into,
   onto.
3. A small word that is part of the verb is capitalised: "Set **Up** a
   Project", "Carry **On** with the Setup", "Sign **In**".

The check enforces 1 and 2 (it lets a small word be either, because only a
person can tell 3 apart); 3 is yours to get right.

### 1.4 Adding words to the page

- A new button, heading, toggle, tab, column heading or field label: Title
  Case.
- A label filled in at run time (`${…}`) is not checked; the words around it
  are.
- If the check finds fewer than a hundred labels, it fails on purpose: a
  pattern in `labelsOf` (`tracker/style.test.mjs`) no longer matches the
  page's source. Fix the pattern, never delete the check.

---

## 2. Tokens: type, colour, space, corners

Every size and colour comes from a named value (a CSS custom property, a
"token") defined once in `:root` at the top of `tracker/web/app.css`. The names
and values are StarCaster's, so the two projects can be compared line for line.
A literal colour (`#00AA00`) or font size (`13px`) in a rule is a bug; a
literal inside a `var(--x, #fallback)` fallback is allowed (MODULE_UI_DOCTRINE
R3, R8). `npm run verify` checks it (`tracker/cssTokens.test.mjs`, SP-320): no
literal colour, and no font size, corner or gap that is not a token, anywhere
below `:root`; and every token in the tables below is in `:root` with its value.

**Font.** `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica,
Arial, sans-serif`, with `-webkit-font-smoothing: antialiased`. Black text on a
white page, and `body` sets its background explicitly.

**Type scale.**

| Token | Size | Used for |
|---|---|---|
| `--text-xs` | 0.75rem (12px) | badges, counts, small-button text |
| `--text-sm` | 0.82rem (~13px) | table cells, field labels, buttons, the line under a title |
| `--text-base` | 0.9rem (~14.4px) | ordinary text, tabs |
| `--text-md` | 1rem (16px) | emphasised text, inputs |
| `--text-lg` | 1.1rem (~18px) | a section heading |
| `--text-xl` | 1.25rem (20px) | a column or card title |
| `--text-2xl` | 1.5rem (24px) | the page title (`--page-title-size`), the Pipeline Stages heading |
| `--tasks-title-size` | 1.75rem (28px) | the Tasks title row's title, the one larger title (SP-727) |
| `--text-3xl` | 2rem (32px) | large display text |
| `--text-4xl` | 2.875rem (46px) | the largest display text, a pod's big number |

Line height: `--leading-tight` 1.25 for headings and one-line controls,
`--leading-normal` 1.5 for text.

**Colours.**

| Group | Tokens |
|---|---|
| Ink | `--ink-primary #000`, `--ink-secondary #475569`, `--ink-muted #5f6e85`, `--ink-warning #b45309` (advisory, not failure) |
| Borders | `--border-strong #475569` (every ordinary border and dividing line; `--border-light` was removed, SP-868), `--border-black #000` |
| Backgrounds | `--bg-page #fff`, `--bg-surface #fff`, `--bg-input #f7f9fc`, `--bg-hover #f1f5f9` |
| Status | `--status-ok #16a34a` (bg `#dcfce7`, ink `#15803d`); `--status-warn #d97706` (bg `#fef3c7`, ink `#b45309`) |
| Buttons | section 3 |
| Focus | `--focus-ring-color #2563eb` |
| Tabs | `--tab-selected #0a74bd` (the selected tab, section 5) |
| Highlight | `--mark-bg #fff3b0` (a search match) |

**Space.** `--space-1` to `--space-8`: 4, 6, 8, 12, 16, 24, 32, 48px. Gaps and
padding use these steps (checked by eye).

**Corners.** `--radius-btn` 10px for buttons, `--radius-input` 8px for boxes
and table wraps, `--radius-container` 20px for cards and pods. Cards and pods
are the Pipeline Status and "Filed" pods, the Add Task box, the ticket box,
the files-made box, each comment, the steps card, the document box, the
project setup boxes and the folding boxes (`details.colex`, `details.group`).
Text boxes, table wraps, filter bars, code blocks and banners stay 8px.
Dialogs, pop-ups, the "saved" card, the Lanes grid and the Console map keep
their own corners. The round "i" buttons are 24px squares
(`--icon-btn-size-sm`) with `--radius-sm` corners (rule 3.8). `cssTokens.test.mjs`
names the corner each card uses (SP-783).

**The tracker's own tokens.** A few parts of the page have no StarCaster
counterpart, so they have tokens of their own, in a separate group at the end of
`:root`: the black header and its colours (`--header-*`), the logo blue of the
Add Task box (`--brand-blue`, `--brand-blue-tint`), the light-blue pods and
their navy (`--pod-*`, `--navy`, `--navy-soft`), the Tasks by Day pod's top-number size and heading width (`--chart-top-size`, `--chart-title-width`, SP-781), link blue (`--link-ink`),
error red (`--ink-error`, StarCaster's `--btn-danger-flat`), the message strip's
three colours (`--message-success`, `--message-error`, `--message-info`,
section 7; its white text is `--btn-text`), the table
heading and filter rows (`--table-head-*`, `--table-filter-*`, StarCaster's
T11 values, which its `_tables.css` writes as literals), shadows and the
dialog backdrop, the Console's feature colours (`--feature-0` to `--feature-9`) and the three true greys of a tile sent back to Rework (`--tile-sent-1` to `--tile-sent-3`, SP-766: written as six digits, equal red, green and blue, and winning over the feature colour),
the six Reporting tiles' pale backgrounds (`--report-tile-type`,
`--report-tile-efficiency`, `--report-tile-started`, `--report-tile-hours`,
`--report-tile-time`, `--report-tile-open`; SP-743: one colour each, dark ink
on all, every tile a black-headed table), small corners for tag chips and icon buttons (`--radius-sm` 4px) and round ones
(`--radius-pill`), and code text (`--text-code`, 0.9em of the text around it).
Colours Dane picked by hand keep their value as a token: the Pipeline Status
pod's green and gold (`--pod-running`, `--pod-soon`, SP-222). (The ticket
page's green buttons, `--ticket-btn-bg` from SP-76, went with SP-321, when every
button took a kind.) A new colour goes into `:root` with a name first; reuse a StarCaster
token wherever one means the same thing.

**Console ribbon fill (SP-776).** A Console tile's ribbon (its facts strip) is filled with its stage's Settings colour, 4% stronger for each whole minute in the stage up to 60% at 15 minutes, with black words; a Live tile's ribbon stays white. **SP-792:** the ribbon is an overlay on the bottom of the tile and is never hidden: a white backing at 75%, the logo showing through, the words solid black. A medium tile shows its time in the stage only; a tiny tile shows a thin colour band with no words; the number sits clear above either.

**Contrast.** Text is always readable on what it sits on; light text on a light
fill is a release-blocking bug (UI_RULES R1, R9). The one deliberate exception
is StarCaster's: white on its Save green, which Dane chose on 2026-08-30.

---

## 3. Buttons

Four kinds and two sizes, and nothing else (UI_RULES C9, 2026-11-05). A button
never sets its own height, padding or colour; it takes a kind.

| Kind | Class | Fill | Hover | Disabled | Use |
|---|---|---|---|---|---|
| Secondary | `btn` | white, `#000` text, `--border-strong` border (the `--btn-secondary-*` tokens) | `--bg-hover`, `--ink-primary` border | `#94a3b8` text, `--border-strong` border | everything that is not one of the three below: Back, Cancel, Refresh, Import |
| Main action | `btn btn-primary` | blue `#0000cc` | `#0000a3` | `#aaaacc` | the one main action on the screen: "Add…", "Create…", Sign In |
| Save and go-ahead | `btn btn-save` | green `#00cc00` | `#00a300` | `#aaccaa` | every Save, and every button that gives the answer a ticket is waiting on Dane for: Merge, Go, Approve, Close |
| Delete | `btn btn-danger` | red `#cc0000` | `#a30000` | `#ccaaaa` | anything that removes |

- Text on a filled kind is white. Font `--text-sm`, weight 600, line height
  1.2, 1px border, `--radius-btn`, no wrapping (`white-space: nowrap`), sized
  to its label (`width: fit-content`), never full width, and never squeezed
  narrower than its label in a row (`flex: 0 0 auto; min-width: fit-content`).
- **Heights**: `--btn-height` 32px, padding 0 0.875rem. Small (`btn-sm`)
  24px, padding 0 0.625rem, `--text-xs`, for buttons inside a table row.
- **One main action per screen**, and it sits in the title row (section 4).
  A screen with no main action has no blue button.
- **Disabled is a colour, never a fade** (`opacity`), and every kind has a
  designed hover.
- **Focus is visible**: `outline: 2px solid var(--focus-ring-color);
  outline-offset: 2px` on `:focus-visible`.
- **An icon-only button** is square, its icon centred (`inline-flex`), and
  carries an `aria-label`, which is its tooltip and its name for screen readers
  (section 1.1).
- **A choice inside a dialog** ("Overwrite", "Save & Publish") is the main
  action, blue, not green.
- **Which kind on the tracker** (SP-321): Sign In, Email Me a Link, Upload
  Document, File in This Order, File in and the "Add…", "Create…", "Send…"
  and "Suggest…" buttons are the main action; every Save is a Save; Delete,
  Reject and every Remove are Delete; Add Comment, a dialog's
  Close, Cancel, Copy, Edit and the rest are secondary. A button in a table
  row is small (`btn-sm`).
- **An answer is green** (SP-415, 2026-11-26, Dane: "the same bright green
  color as Save and other affirmative steps"). A button that gives the answer
  a ticket is waiting on him for is the Save kind, `btn btn-save`, because it
  is the step he is expected to take: Merge, Go, Approve and Close on the
  ticket page, and Merge, Close, Go and the pick list's Send on the mlist page.
  So is each answer a card names ("Restarted", SP-626). Answer in VS Code is
  green only when it is the one answer there is, and secondary beside others.
  Answered in VS Code sits under it, secondary, and posts "answered in VS Code"
  as his comment: the chat ends in one press, never a typed reply (SP-626).
  This reverses SP-321, which had Merge, Go and Approve blue. A free-text
  reply (the mlist page's Something Else Send; the ticket page has none since SP-613) stays secondary:
  it is not the answer the card asked for. `tracker/buttonKinds.test.mjs`
  checks every one of them.
- **Add Task is green too** (SP-722, 2026-12-23, Dane: "a green 'Add Task'
  button under the Board/List/Console element"): the one "Add…" button that is
  `btn btn-save`, on every Tasks page. In the standard Tasks header (section
  4) it sits at the right of the trail's row and opens the blue Add Task box
  under the title row. Its words are `--text-md`, the one button larger than
  `--text-sm`. In the box, every button along the bottom is green too: Suggest
  Titles, Submit Task, Suggest Again and Close (SP-730, SP-748). The Suggest
  button, right aligned on the row below the Project and Priority pickers
  (with the title toggle at its left), names the side a press shows: Suggest
  Tasks while the
  form shows, Add Single Task while Suggest Next Tasks does (SP-822: "Write"
  did not say it brings the form back). The box's × is `--text-2xl`
  and bold (SP-748). The Project dropdown is on every Tasks page: on a
  project's page it starts on that project, in All Projects on Pick a Project.
  It has a 3px `--btn-green` border while it reads Pick a Project, and the
  ordinary one once a project is picked (SP-735, SP-748).
  Every other "Add…" button stays blue.

**Not a kind.** These buttons draw themselves in rules of their own, and are
the only ones the check lets through without `btn` (`EXCEPTIONS` in
`tracker/buttonKinds.test.mjs`, which names each one's class): the icon buttons
(`action`, `status-info`, `suggestion-info-open`, `section-info`, `drag-handle`, the
chips' `remove-tag` ×), a dialog's corner × (`close`), the message strip's ×
(`message-close`, section 7), a table heading's
`sort`, "Forgot Password?" written as a link (`link`), a Console tile's
feature chip (`feature-pick`), a Reporting KPI figure's label (`kpi-open`), an entry in the Tasks by
Day chart's key (`key`), the Pipeline Status pod (`pipeline-pod`), the round link icon between Queued tiles on the Console (`link-icon`), a hung-up ticket's green dot on the List and in "+N More" (`hangup-open`), the star after a ticket's title that offers three better titles (`title-star`), and the video icon just right of Reporting's filter bar (`film-button`, SP-878; as tall as the bar, green with the camera, yellow under the percent and red with the play icon, Dane, 2026-12-30: here red means Play, not Delete).
A new exception is added to that list, with its reason, in the same pull
request; anything else takes a kind.

This replaces two page-level looks Dane had asked for before: the ticket page's
all-green buttons (SP-76) and the Settings page's rounded dark-blue ones
(SP-289). He chose StarCaster's four kinds for every page on 2026-11-15.

---

## 4. The title row and headings

- **One title row per screen** (UI_RULES R11): the page title (`<h1>`,
  `--page-title-size` 24px, weight 800, line height 1.25) and the screen's
  buttons on the same row, the buttons at the right. Never two titles.
  The Tasks pages add rows of their own to this: the standard Tasks header,
  next.
- **The standard Tasks header** (Dane, SP-732, 2026-12-23: "our standard layout
  for the heading section of the entire Tasks section"). Every Tasks page has
  these rows, in this order:
  1. the trail, "Tasks > List", with the green Add Task button at its right;
  2. the title, the Pipeline Stages pod centred, and the view tabs (Console /
     List / Lanes; the Board is retired, SP-729) at the right;
  3. the Add Task box, shut until its button is pressed;
  4. the filter bar: the pickers and the search, in the one order every bar
     uses (SP-403), then the Features key on the Console;
  5. the page itself.

  **A filter bar is one row (SP-769, Alphire UX 8.10).** A bar fits at 1024
  pixels and every width above by sizing, in this order, using only as many
  steps as it needs: Search takes the room left and never less than 16
  characters; labels get shorter (Started, Ended), with the full words on hover
  and read by a screen reader; the smallest text size; smaller spacing; and a
  set width for each picker (`--field-w-pick`), a long name cut with an
  ellipsis and shown whole on hover, so it never widens the bar. When sizing is
  not enough, a bar gets a Filters button with a count, a Clear and a small
  panel (SP-771). On the Console and Search the bar is drawn whole first; when
  its controls would wrap, the pickers (and on the Console the Features key)
  move into the panel and the bar shows only Search, **Filters** and **Clear**.
  The button reads "Filters (2)" with two filters in use and "Filters" with
  none; Ticket Number and the Features key are not filters, so the count
  leaves them out. Clear puts every picker back to Any (All Projects for
  Project) and empties Search. The panel opens by mouse and keyboard
  (`aria-expanded`, Escape closes it and returns focus to the button, a click
  outside closes it) and stays open through a redraw. One shared piece of code,
  `wireFilterFit` in `tracker/web/page-filter-fit.mjs`, does it for both pages,
  so another bar can use it.

  **The List's bar turns into an edit bar (SP-854).** It starts with a **Check
  All** checkbox, and every List row starts with one of its own. While any
  ticket is ticked, the bar says how many ("3 checked"), the filters give
  their room to the fields that can be set together (Topic, Type, Priority,
  Assigned To, each on "—", leave unchanged), Project and Search are greyed
  out, and **Edit All** (green, it saves) and **Cancel** sit at the right end.
  The filters keep their choices and come back when nothing is ticked. This
  bar never folds into the Filters panel: from 1024 to 1279 pixels the greyed
  Project and Search show their boxes without their words, and stay named for a
  screen reader.

  `tasksHeader` in `tracker/web/app.mjs` draws the first four, and a page never
  writes one of them itself. List, Lanes, the Console, Task Details,
  Waiting on You and Search all use it (SP-733). A row with nothing to show is
  left out, never drawn empty: Task Details has no filter bar. A page that is
  not one of the views marks no tab. A trail there starts at "Tasks", a link to
  the Tasks page, and names the page, not the project: the header and the
  Project picker already say which project it is.
- **The trail stays.** The tracker's trail above the title (`nav.trail`:
  "Tasks > List") does the job of StarCaster's "Section:" prefix,
  so the title itself is the bare name: "Tasks", not "Spirality: Tasks". Dane,
  2026-11-15.
- **At most one line under the title**: one sentence, 150 characters or fewer,
  `--page-desc-size` (`--text-sm`), `--ink-secondary`, and only when the screen
  needs it.
- **Nothing below the title is bigger than it, and there are three heading
  levels under it** (R10, R12): a column or card title (`--text-xl`, 20px,
  800), a section (`--text-lg`, 700), a sub-section (`--text-base`, 700), all
  `--ink-primary`. The two pods, Pipeline Stages and the Reporting KPI pod,
  draw their heading at `--text-pod-heading` (1.375rem), still under the title,
  except that the Pipeline Stages heading is `--text-2xl` (24px), weight 700,
  10px above the stages, with the stage names and times at `--text-md` (16px)
  (Dane, SP-727). Its title row's title, on every Tasks page, is the one
  larger title, `--tasks-title-size` 28px, so the heading is still under it.
- **No spaced capitals and no pill badge as a heading** (R12).

---

## 5. Tabs

Switching between views of the same thing is a tab, never a button (UI_RULES
C9, tabs): the Console / List / Lanes switch and the Settings tabs.

- A tab bar is its own row under the title, with a 2px `--border-strong`
  bottom border and 16px below it. One exception: the Tasks page's Console /
  List / Lanes tabs sit at the right-hand end of its title row, the only
  thing on it besides the title (section 4), with no gap below them and the line under them only as wide as
  the tabs (Dane, SP-326, 2026-11-16). The Settings tabs keep their own row.
- A tab is transparent text, padding 8px 16px, `--text-base`, weight 500,
  `--ink-secondary`; the selected one is `#0a74bd`, weight 700, with a 3px
  underline in the same colour. The Tasks page's own three tabs are the
  exception (Dane, SP-752): `--text-md`, weight 700 and `--brand-blue` on all
  three, chosen or not, turning `--tab-selected` on hover and keyboard focus;
  the 3px underline alone marks the chosen one. The Settings tabs and the
  phone list tabs keep the look above.
- `role="tablist"` and `role="tab"` with `aria-selected`, or links with
  `aria-current` where each tab is its own address.

---

## 6. Forms

- **Every box has a permanent label** (MODULE_UI_DOCTRINE §2, Forms). The text
  shown inside an empty box is an example, never the instruction: not "Add a
  tag, then Enter".
- **A short setting keeps its label beside it; a text box takes its label
  above** (UI_RULES L9). Short settings are a colour, a switch, a number, a
  list to pick from. Labels are left-aligned, in a column `minmax(140px,
  max-content)` no wider than 16rem, and a label never wraps past two lines.
- **A box is sized to what goes in it** (W7, W1): `--field-w-number` 6ch,
  `--field-w-short` 24ch, `--field-w-long` 48ch, each plus 2rem for padding and
  never wider than its container. Several short boxes can share a row. A box
  is not `width: 100%` because the form is wide.
- **Box style**: 1px `--border-strong` border, `--radius-input`, vertical
  padding `--field-pad-y` (`calc(0.55rem - 2px)`), `--bg-input`; on focus the
  border turns `--ink-primary`.
- **Radios and checkboxes**: the control on the left, its label on the right,
  one per line. Never a second caption repeating a checkbox's label.
- **A `<label>` wraps one simple control, never a widget that holds buttons**:
  a click on a label presses the first button inside it (StarCaster DOCTRINE
  §5.35).

---

## 7. Messages, empty states and wording

- **A message appears once, in one strip** between the header and the page,
  in normal flow, never floating over the work (UI_RULES S9, 2026-11-05).
  One message at a time; an error stays until its × is pressed, a result
  (success, or information that is not a progress line) closes after four
  seconds, and the page scrolls the strip into view. A progress line (an
  information message ending in "…", such as "Saving…") stays until the
  step it names ends and its result replaces it, or until the sign-in view
  is drawn, which empties the strip. Padding 8px 16px, `--text-sm`, weight 500, white text on success
  `#2f855a`, error `#c53030`, information `#1a73e8`.
  On the tracker the strip is `div#messages`, right after the header, and a
  button reports there by calling `showMessage` in `tracker/web/app.mjs`
  with its kind (`success`, `error` or `info`) and words; it is never fed by
  copying a note. Opening another page empties it; the page reading itself
  again every half minute does not. The Settings page's Stage Colours Save was
  the first to use it (SP-323); List, Lanes, the Console, Waiting on You,
  Search, Task Details and the Add Task box are on it (SP-757), and so are
  Projects, Users, Docs, Topics, Settings and API Usage (SP-758).
  `tracker/messages.test.mjs` fails on any note beside a button, apart from
  its named exceptions with their reasons: the sign-in, Forgot Password and
  Set Your Password pages, a setup field's own note, and the Add Task box's
  live Suggest Next Tasks line. A failed read stays beside its list, and a
  page that cannot be drawn at all says so in place of the page. A failed
  Save redraws nothing, so what was typed stays. A save that worked whose
  page then cannot be read again is said once, with its own words and "The
  page could not be read again", through `redrawAfter` in `app.mjs`, the one
  redraw every page uses (SP-758); a read that made no change claims none. On
  Settings a refused Save that another row's Save displaces from the strip is
  written again in red beside its own row, with what was typed.
- **After a Save**, the page scrolls to the top and a small card says it
  saved, then fades by itself after three seconds, with nothing to close
  (MODULE_UI_DOCTRINE §2, Feedback, 2026-11-04). On the tracker it takes the strip's
  place, so there is still one message at a time; a Save asks for it with
  `showMessage(…, { afterSave: true })`. **A Save on a List row is the
  exception** (SP-757): the reader is in the middle of a list, so the page
  does not scroll. Its "Saving…" and its result pass `inPlace: true`, which
  sticks the strip to the window just under the header, so the message is in view where
  the reader is.
- **An error says what happened and what to do, in terms of the thing the
  reader touches, and names the specific thing**; a message that cannot tell
  the cause says what happened and stops ([DOCTRINE.md](DOCTRINE.md) §2.1 to
  §2.3).
- **An empty list names what it would hold and why it is empty**: "Nothing is
  waiting on you", not "None." Dane cannot read the database, so empty and
  broken look the same unless the page says which ([DOCTRINE.md](DOCTRINE.md)
  §5.31).
- **When one action can mean two things, ask, naming both** (StarCaster
  DOCTRINE §2.4).
- **Labels are short and never wrap**; unclear wording is a bug; text is never
  cut through a word (UI_RULES L2, L3, L4, L7). Where text must be shortened,
  break between words.

---

## 8. Tables

- **One table look** (UI_RULES T11, 2026-11-05): the heading row is black with
  bold white text, left-aligned; a filter row (`tr.table-filter-row`), where a table has
  one, sits above it in `#b8e0ff` with `#0b3d7a` text, as StarCaster's T11
  has it, and scrolls away while the heading row stays. Heading cells are padded `calc(0.65rem - 2px) 0.85rem`, body
  rows 0.5rem top and bottom.
- **A table sits in a wrap** (`.table-wrap`): 1px border, `--radius-input`,
  at most `max(20rem, 100vh - 10rem)` tall, scrolling inside itself both ways,
  with the heading row fixed at the top while the rows scroll.
- **The page never scrolls sideways**; only a table's own wrap may (T0, T2,
  T8).
- **A name is never cut short** (T-1); an id is a link (T4); every row carries
  its full set of actions, in the last column, in one row of icons (T3).
- **A list that grows has search, filter and sort** (T1).
- **Every filter bar wears the filter colour** (SP-691): light blue `--table-filter-bg` with navy `--table-filter-ink` text, on List, Lanes, Console, Reporting, API Usage, Waiting on You, Search and the Docs filters (Alphire UX RULEBOOK 8.2).
- **Sorting is a button in the heading cell, with `aria-sort`.** This is the
  one place the tracker differs from StarCaster on purpose: StarCaster forbids
  a button inside a `<th>` and sorts on a click of the cell itself, while the
  tracker's button (SP-174) can be reached from the keyboard and tells a
  screen reader which way the column is sorted.
- No `style=""` on a table, or anywhere else on the page.

---

## 9. Dialogs

A dialog is as wide as what is in it (UI_RULES D7): `width: max-content;
min-width: min(<floor>px, 100%); max-width: min(75vw, 100%)`, never a fixed
width on its own. Text inside it is no wider than 56ch.

**Every question is Spirality's own dialog, never the browser's** (Alphire UX 9
and 3.9, SP-759). The tracker page has no `confirm(` or `prompt(`; `npm run
verify` fails if one comes back. It asks through `askFirst()` in
`tracker/web/page-dialog.mjs`: a corner ×, Escape closes it, the keyboard
stays inside it, and the button that opened it gets the keyboard back. Cancel
(white), the × and Escape write nothing; only the named button goes ahead,
once. The button names the act: Delete and Remove are red, a go-ahead (Merge,
Go, Approve, Close) is green, a choice (Rename, Upload Again) is blue. The
dialog sits on `<body>` and the timed refresh holds while it is open, and a
redraw already reading when it opens gives up before it replaces the page, so
a button a handler holds is still on the page when the answer comes (a read
that a page may do without, such as the stage colours, lets that stop through
and never swallows it); a change of the page's address (Back, a link) or the
session ending answers no and closes it, and while such a draw is under way a
question asked of the old page answers no at once. Only a press that began on the backdrop closes it, and an input
method's Enter never submits a rename. The × is named
Dismiss, so it is never read as the go-ahead Close, and the question names the
dialog.

**A dialog may have two columns** when it shows a list beside a form (the
Tasks by Day dialog: the form on the left with the day's annotations listed under it, the tasks on the
right). It sets only a floor (`min-width: min(1100px, 100%)`) like any dialog, the list scrolls in its
own box while the form stays put, and on a narrow window (800px and under)
the columns stack with the form's side first.

**The Pipeline Status stage panel** (SP-785) has a header band in the Pipeline
Stages box's own light blue (`--pod-bg`): the stage's Lucide line icon at stroke
width 1, its name, and under it one live line in the table's own words (next
pass, how often it wakes). While a panel is open the table behind it takes no
room, so the box is as wide as the panel's text; Back and Close sit on one row.

---

## 10. Small rules that hold the rest together

- **Icons** are one line-icon family (Lucide), stroke width 1, in
  `currentColor`.
- **`!important` is a smell**: fix the rule that loses instead.
- **Every text box survives a 40-character word** with no spaces in it
  (`overflow-wrap: anywhere` on names, cells and cards).
- **Layout never lives only inside a breakpoint** (R1): a `@media` rule only
  adjusts a layout the base rules already set.
- **A section that opens and closes is a `<details>`**, or a button that
  changes `aria-expanded`; never one that rewrites its own HTML to swap an
  arrow.
- **Interactive things are real `<button>`s and links**, and an image has alt
  text.
- **A hung-up ticket's tile carries a red dot with a black border** (SP-816),
  in the exact middle of the tile, a quarter of its width and never under 8
  pixels, on the Console and Lanes. One function draws it
  (`renderHangupDot`), its colours and size are the `--hangup-dot-*` tokens,
  and it never blinks or pulses. The tile's popup says why ("Hung Up:", "Whose
  Move:", "Holds Up:") and its spoken label ends "; hung up:" and the reason.
  When the check has not run for 15 minutes, both pages say so in one line, so
  no dots never wrongly means no hangups.
- **On the List, a hung-up ticket's whole row is pink and its red dot sits
  under the Ticket number** (SP-817). The pink is the `--hangup-row-bg` token,
  it stays pink under the mouse, and every word in the row keeps 4.5 to 1
  contrast on it (`cssTokens.test.mjs`). The dot is a focusable mark: rest the
  mouse on it or tab to it and the shared popup gives the same reason lines as
  the tile popup.
- **A hung-up ticket a hand-run session can move carries a green dot, not a
  red one** (SP-884): green means the operator can do something about it, by
  starting a live session. Same size, place and border; only the fill changes
  (`--hangup-dot-hand-run`). It is never said by colour alone: the popup's
  first line is "Needs a Hand-Run Session:" and the spoken label says "needs a
  hand-run session:". A "+N" is green only when every hung-up ticket it hides
  is; one red ticket keeps it red. The List row stays pink. Clicking a green
  dot opens a dialog, never the ticket: what the task is, why it waits, and a
  prompt for Claude with a copy icon. "Prompt copied" or "Prompt not copied"
  shows inside the dialog, because the message strip is behind it.
- **A style written for a container must not reach the user's text inside
  it** (StarCaster DOCTRINE §5.36): ticket descriptions and comments keep their
  own formatting.

---

## 11. What is not adopted, and why

- **StarCaster's Builder**: its settings panels, field strips, panel lattice,
  spacing boxes, size steps and depth colours (UI_RULES D, W8, W9, the E rules
  of MODULE_UI_DOCTRINE), and its theme overrides (A).
- **Tenants' published pages**: the R rules of MODULE_UI_DOCTRINE §1b, the P
  rules, and all of `docs/DEVICE_STYLES.md` (desktop, tablet and phone styles
  of a tenant's page).
- **Phone layouts.** The tracker fits phones (SP-836): one site that adapts to
  the screen, at the same addresses. StarCaster's rule for the header folding
  behind a Menu button applies, at 960px here (StarCaster's is 720px): the
  header is the logo, the bell and a Menu button, and Menu opens the site
  links, who is signed in and Sign Out. Every phone rule lives in
  `tracker/web/phone.css`, inside that one width. The line under a title
  clamped under 640px still waits.
- **StarCaster's `docs/Markdown Files/STYLE_GUIDE.md`** (April 2026): its
  sections on buttons, forms and the line under a title are superseded by the
  rules above, in StarCaster too.

---

## 12. Where the tracker stands

Walked on 2026-12-26 (SP-760), rule by rule against Alphire UX sections 1 to
10, with the made-up data of `node tracker/demo.mjs`, never the live tracker.
Pages opened in a real browser at 1440 and 1024 pixels wide: Tasks (List, Lanes,
Console), Search, Task Details, Projects, Users, Topics, Docs, Reporting, API
Usage, Settings, Waiting on You, the sign-in page, the Add Task box, a delete dialog and the page for a ticket that
does not exist. At each width the walk checked that the page does not scroll
sideways and that each filter bar is one row. A rule is **met**, an
**exception** (Dane asked for the difference; the ticket is named) or a **gap**
(a ticket is named). Rules are cited by their Alphire UX number, in Spirality's
own words.

| Rule | Where it stands | What checks it |
|---|---|---|
| 1.1 to 1.3 Title Case | Met: buttons, links drawn as buttons, headings, toggles, column headings, tabs, field labels, tab titles and the trail. | `style.test.mjs` |
| 1.4 A check that finds too few labels fails | Met: the label finder fails on purpose when it finds far fewer than the page holds. | `style.test.mjs` |
| 2.1 No literal colour or size | Met: every colour, font size, corner and gap outside `:root` is a token. | `cssTokens.test.mjs` |
| 2.2 Shared names and values | Met: the shared group comes first in `:root`, with a recorded fingerprint. | `cssTokens.test.mjs` |
| 2.3 A new colour gets a name first | Met: no literal colour outside `:root`. | `cssTokens.test.mjs` |
| 2.4 Text readable on its ground | Met: the four darkened pairs are checked at 4.5:1. The grey bell on the black header uses the header's quiet ink (`--header-ink-quiet`, about 8:1), not the page's muted grey. White on the Save green stays as Dane chose it (2026-08-30). | `cssTokens.test.mjs` |
| 2.5 The font | Met: the system font, with antialiasing; `body` sets its background. | The walk |
| 2.6 An app's own tokens come after the shared ones | Met: the own group follows the shared group and repeats none of its names. | `cssTokens.test.mjs` |
| 2.7 A card or pod has the container corner | Met (SP-783): the cards and pods named in section 2's "Corners" use `--radius-container`, and the three "i" buttons are 24px squares with `--radius-sm`. | `cssTokens.test.mjs`, the walk |
| 2.7 A border is dark enough to see | Met (SP-868): `--border-strong` is `#475569`, over 4.5:1 on every background, and every ordinary border and dividing line uses it; `--border-light` is removed. The chart grid uses it too; the switched-off chart key keeps its own pale fill, `--key-off-fill`, because it is a fill, not a border. | `cssTokens.test.mjs`, the walk |
| 3.1 and 3.2 Every button is `btn` plus a kind | Met, apart from the listed exceptions: the sort button, the dialog's corner ×, the message strip's ×, the black link and the icon buttons. | `buttonKinds.test.mjs` |
| 3.2 The orange answer button | Exception: a card with steps to run draws an orange answer button and border (RS-101). Every other card is Save green (SP-415). | `buttonKinds.test.mjs` |
| 3.3 and 3.4 Two heights, one shape | Met: 32px and 24px, never wrapping. | `buttonKinds.test.mjs` |
| 3.5 Disabled is a colour | Met: no `opacity` on a disabled rule. | `buttonKinds.test.mjs` |
| 3.6 Focus is visible | Met on every kind. | `buttonKinds.test.mjs` |
| 3.7 One main action in the title row | Exception: the Add Task button is green and sits on the trail's row, its words one size up (SP-730, SP-732). | `titleRow.test.mjs` |
| 3.8 to 3.10 Icon buttons, dialog choices, row icons | Met: icon buttons are squares with an `aria-label`; the walk found no labelled row action. | The walk |
| 3.11 Controls that are not a kind are listed | Met: the list is in `buttonKinds.test.mjs`. | `buttonKinds.test.mjs` |
| 4.1 One title row, one title | Met, with the Tasks exceptions: the Tasks pages' title is 28px (SP-727) and their header is the standard one, drawn by `tasksHeader` (SP-732, SP-733). | `titleRow.test.mjs` |
| 4.2 and 4.3 A plain title, one line under it | Met: the trail shows where a page nests; the title is the bare name. | The walk |
| 4.4 Three heading levels, none bigger than the title | Exception: the pods' headings (the Pipeline Stages pod's 24px, SP-727) are bigger than the sections under them, and at 28px the Tasks title is above them. Everything else is met. | `titleRow.test.mjs` |
| 4.5 No spaced capitals, no pill as a heading | Met. | The walk |
| 4.6 A toolbar under the title is one row | Met, counted across each whole bar: List and Lanes are one row at 1440 and two at 1024; Waiting on You and Reporting are one row at 1440 and two at 1024 (SP-769); the Console and Search are one row at 1024, 1100, 1280 and 1440 through the Filters button (SP-771). | The walk |
| 5.1 and 5.2 The tab bar and the tab | Exception: Console / List / Lanes sit at the right of the Tasks title row, their line as wide as the tabs (SP-326, SP-362), drawn bold, one size up and logo blue, darker on hover (SP-752); the Settings tabs have a row of their own and the shared look. | `titleRow.test.mjs` |
| 5.3 Tabs reachable from the keyboard | Met: the tabs are links with `aria-current`. | `titleRow.test.mjs` |
| 6.1 A permanent label on every box | Met: a visible label, or an `aria-label`. | `forms.test.mjs` |
| 6.2 and 6.3 Label beside or above; left-aligned | Met. | `forms.test.mjs` |
| 6.4 A box is sized to what goes in it | Met: the width tokens; none full width. | `forms.test.mjs` |
| 6.5 Box style | Met: the box tokens; a locked box is muted. | `forms.test.mjs`, `cssTokens.test.mjs` |
| 6.6 Nothing overlaps or is pushed out of view | Met at 1440 and 1024: the page does not scroll sideways. The header ran 18px past the window at 1024 and now fits (SP-760). | The walk |
| 6.7 to 6.9 Radios, labels, the right control | Met as far as the walk saw; no test holds it. | The walk |
| 6.10 Label wrapping is a setting of each form and table | Met at the default, two lines at most. The per-form setting and its list are built in each app later, as the rule says. | The walk |
| 7.1 One strip, one message at a time | Met on every page. | `messages.test.mjs` |
| 7.1 A Topics error stays after Cancel | Intended: an error stays until its × is pressed, so it stays after Cancel too. | `messages.test.mjs` |
| 7.2 After a Save, a card | Met. | `messages.test.mjs` |
| 7.3 An error says what happened and what to do | Met. A refused Settings value keeps what was typed last, including a value typed while that Save was being answered (SP-760). | `messages.test.mjs` |
| 7.4 An empty list says what it would hold and why it is empty | Met: the project lists say whether no project exists or the person is on none (SP-760). | `messages.test.mjs` |
| 7.5 to 7.8 Ask when it can mean two things, short words, say each thing once, no stale screens | Met as far as the walk saw; no test holds it. | The walk |
| 8.1 One table look | Met: black heading rows, left-aligned, padded from the tokens. | `tablesDialogs.test.mjs` |
| 8.2 A filter row above the heading row | Met: no table has one yet; the rule is in place. | `tablesDialogs.test.mjs` |
| 8.3 A table sits in a wrap | Met. | `tablesDialogs.test.mjs` |
| 8.4 The page never scrolls sideways | Met at 1440 and 1024, on every page walked, after the header fix. | The walk |
| 8.5 A name is never cut short | Met as far as the walk saw; no test holds it. | The walk |
| 8.6 A list that can grow has search, filters and sort | Met. The Projects, Users, Topics and Tags tables each have a Search box, sortable headings and a count line, all drawn by the one shared `wireList` (SP-770); Tasks, Docs and API Usage have their own. | `filterBars.test.mjs`, the walk |
| 8.7 Sorting is a button with `aria-sort` | Met. | `tablesDialogs.test.mjs` |
| 8.8 A new list takes the shape of the one beside it | Met as far as the walk saw; no test holds it. | The walk |
| 8.9 No `style=""` | Met in the source; the Lanes and Console pages set sizes from the script, which the page's rules allow. | `cssTokens.test.mjs` |
| 8.10 A filter bar is one row | Met at 1024 pixels and wider for List, Lanes, Waiting on You, Reporting and API Usage (SP-769), and for the Docs reference filter (SP-760), by sizing alone, and for the Console and Search by the Filters button and panel (SP-771). | `filterBars.test.mjs`, the walk |
| 9.1 to 9.3 Dialogs | Met: as wide as what is in them, at most 56ch of text, closing with Escape. | `tablesDialogs.test.mjs` |
| 10.1 Icons, stroke 1 | Met. | `cssTokens.test.mjs` |
| 10.2 `!important` | Met: `app.css` holds none. | The walk |
| 10.3 A 40-character word | Met: names, cells, cards and the strip break anywhere. | The walk |
| 10.4 No layout only in a breakpoint | Met: each `@media` rule adjusts a layout the base rules already set. | The walk |
| 10.5 to 10.9 Details, real buttons, user text, focus, tiles | Met as far as the walk saw; no test holds it. | The walk |
| 10.10 Phones | Not decided in Alphire UX; Spirality's phone rules are `tracker/web/phone.css`, one narrow-screen query (SP-836). | `tracker/web-phone.test.mjs` and the walk |

**Styles no page uses** were removed (SP-760): `.field-short`, `.quick-reply`
and `.edit-note`. `.table-filter-row` stays, though no table has a filter row
yet: the rule for one is in place and `tablesDialogs.test.mjs` holds it.

**The checks.** `tracker/style.test.mjs` checks section 1;
`tracker/cssTokens.test.mjs` checks section 2 and the icon strokes of section 10;
`tracker/buttonKinds.test.mjs` checks section 3;
`tracker/titleRow.test.mjs` checks sections 4 and 5;
`tracker/forms.test.mjs` checks section 6;
`tracker/messages.test.mjs` checks section 7;
`tracker/tablesDialogs.test.mjs` checks sections 8 and 9;
`tracker/filterBars.test.mjs` checks the filter bars' look.
Each part adds its check to `npm run verify`, as StarCaster's
`scripts/check_ui_doctrine.cjs` does for its screens: every `<button>` has a
kind; no literal colour or font size outside `:root`; no `style=""`; no
`opacity` on a disabled rule; dialog widths; every box has a label.
