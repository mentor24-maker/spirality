# Form Instructions Scan

Scanned 2026-12-23 on `main` at `c55c3f8` for SP-720 (sliced from SP-719).
Nothing was changed: this is a list for Dane to choose from. Each one he
picks becomes its own later request.

**Count: 59 always-shown instruction lines in forms** (4 more source lines
are left out, see the last section). Add Task's Files line is not
here: SP-719 already moved it.

| Page | Lines |
| --- | ---: |
| Add Task (Suggest side) | 1 |
| Ticket page, Copy To box | 1 |
| Ticket page, Change panel (edit fields) | 6 |
| Ticket page, action-card captions | 11 |
| Docs | 3 |
| Users | 1 |
| Sign-in, choose your password | 2 |
| Sign-in, forgot password | 1 |
| Settings, Stage Colours | 1 |
| Usage, Switch Account | 1 |
| New Project | 7 |
| Edit Project | 9 |
| Set Up a Project | 13 (9 always, 4 only for a project coming from ClickUp) |
| Projects, setup form note | 2 |

How to read the recommendations: **i icon** = move behind an "i" icon that
opens a modal, as SP-719 did for Files; **shorten** = keep it on screen with
fewer words; **remove** = the label or the page already says it; **keep** =
the person needs it before typing.

## Add Task (Suggest side)

| Field | Exact words | Where | Recommendation |
| --- | --- | --- | --- |
| Suggest Next Tasks, above Guidance | Reads the project (its plans, documents and code), its Context Documents and its open tickets, and suggests what to do next. Put them in order, untick any you do not want, and file the rest as requests. | `tracker/web/page-add-task.mjs:86` | i icon: two sentences of explanation shown on every open of the box |

## Ticket page: Copy To box

| Field | Exact words | Where | Recommendation |
| --- | --- | --- | --- |
| Copy To | A new ticket with this title and description, in Requested there. This ticket stays exactly as it is. | `tracker/web/page-ticket.mjs:67` | shorten: "Makes a new request there; this ticket does not change." |

## Ticket page: Change panel (edit fields)

| Field | Exact words | Where | Recommendation |
| --- | --- | --- | --- |
| Outcome (while open) | Set when the ticket closes. | `tracker/web/render-ticket.mjs:1478` | remove: the box is disabled and reads "Still Open" |
| Tags | Type a tag and press Enter. | `tracker/web/render-ticket.mjs:1506` | i icon |
| Topic (has topics) | Pick one of the project's topics. | `tracker/web/render-ticket.mjs:1511` | remove: it is a drop-down |
| Topic (no topics) | This project has no topics yet: make one on the Topics page. | `tracker/web/render-ticket.mjs:1511` | keep: it is the only way to learn why the box is empty |
| Name (once a pull request is recorded) | The name cannot change now: a pull request is recorded, and its title must match the name exactly. | `tracker/web/render-ticket.mjs:1494` | shorten: "Locked: a pull request is recorded." (the same kind as Edit Project's "It cannot change" lines) |
| Files | Any file type, up to 10 MB each. Press Upload; the file then shows under Attachments. | `tracker/web/render-ticket.mjs:1549` | i icon, the same treatment as Add Task's Files |

(The Topic line is one source line with two wordings, so it has two rows.)

## Ticket page: action-card captions

These are plain paragraphs under a button, inside the button's own form. They
are not `class="hint"` but they are standing instructions.

| Button | Exact words | Where | Recommendation |
| --- | --- | --- | --- |
| Delete | Nobody has started this ticket yet, so it can still be deleted, with its comments. | `tracker/web/render-ticket.mjs:1430` | shorten, or remove: the button is only drawn while the ticket is unstarted, so the line explains why it is there |
| Merge | Posts "<merge phrase>" as your reply; the relay merges it within a few minutes. | `tracker/web/render-ticket.mjs:976` | shorten, or i icon |
| Close | Posts "<close phrase>" as your reply; <when the relay acts>. | `tracker/web/render-ticket.mjs:1043` | shorten, or i icon |
| Go | Posts "<go phrase>" as your reply; the relay queues it on its next pass. | `tracker/web/render-ticket.mjs:1077` | shorten, or i icon |
| Answer button | Press only after you have done every step on this card. Posts your answer; the relay acts on it at its next pass. | `tracker/web/render-ticket.mjs:1175` | keep the first sentence (it prevents a wrong press); i icon for the rest |
| Chat answer | Press this when the chat has settled it; it posts your answer so the ticket moves on. | `tracker/web/render-ticket.mjs:1219` | i icon |
| Chat opener | This one needs a conversation. / For any other answer. Opens a chat about this ticket on this computer. | `tracker/web/render-ticket.mjs:1222` | shorten |
| Pick a choice | Choosing one posts its letter as your reply; the relay acts on it at its next pass. | `tracker/web/render-ticket.mjs:1323` | i icon |
| Approve | Moves it to Requested; the intake lane writes it up as a spec for you to say go to. | `tracker/web/render-ticket.mjs:1365` | shorten |
| Reject | Moves it to Live with the Won't Do tag and a note that nothing shipped. | `tracker/web/render-ticket.mjs:1369` | shorten |
| Held bug report | No loop reads a reply on a bug report held for you, so there is no reply box here. Approve or Reject it; the Change panel on the right still works for anything else. | `tracker/web/render-ticket.mjs:1371` (words at `:1348`) | shorten: explains a missing box, and only shows on held reports |

## Docs

| Field | Exact words | Where | Recommendation |
| --- | --- | --- | --- |
| Find a Document | By its title or its path. | `tracker/web/render-docs.mjs:293` | remove: the label and the box say it |
| Task Files, intro | Files kept on the tasks of <project>. Pick another project on the Projects page. | `tracker/web/page-docs.mjs:81` | shorten |
| Add File, File | Up to 10 MB. It shows here and on the task's own page. | `tracker/web/page-docs.mjs:88` | i icon, the same treatment as Add Task's Files |

## Users

| Field | Exact words | Where | Recommendation |
| --- | --- | --- | --- |
| Invite, Email | Their email. They get an email with a link to choose their name and password. It works once, for 7 days. | `tracker/web/page-users.mjs:79` | shorten: "They get a link that works once, for 7 days." |

## Sign-in: choose your password

| Field | Exact words | Where | Recommendation |
| --- | --- | --- | --- |
| Password | At least <MIN_PASSWORD> characters. | `tracker/web/render-shell.mjs:320` | keep: a rule the person needs before typing |
| Confirm Password | The same password again. | `tracker/web/render-shell.mjs:323` | remove: the label says it |

## Sign-in: forgot password

| Field | Exact words | Where | Recommendation |
| --- | --- | --- | --- |
| Email | Type your email. If it has an account, a link to set a new password is emailed to it. The link works for 1 hour. | `tracker/web/render-shell.mjs:354` | shorten: "We email a link that works for 1 hour." The "if it has an account" half is deliberate: it does not reveal which emails have accounts, so keep that meaning |

## Settings: Stage Colours

| Field | Exact words | Where | Recommendation |
| --- | --- | --- | --- |
| Stage Colours form | Choose a colour for each stage of the loop. The same colours show for everyone. | `tracker/web/page-settings.mjs:49` | shorten: the heading and the table say the first half; keep "shown to everyone" if wanted |

## Usage: Switch Account

| Field | Exact words | Where | Recommendation |
| --- | --- | --- | --- |
| Under Switch Account | Adding a new account still takes `claude setup-token` and `bash scripts/claude_token_to_doppler.sh` on the Mini. Hand-run sessions keep their own sign-ins. | `tracker/web/render-usage.mjs:203` | i icon: a setup note most visits do not need |

## New Project

All seven go through the `field` helper (`tracker/web/page-projects.mjs:404`);
the lines are the calls at `:438` to `:444`.

| Field | Exact words | Where | Recommendation |
| --- | --- | --- | --- |
| Slug | Its part of every address, like my-project: small letters, digits and hyphens. | `page-projects.mjs:438` | keep: a format rule |
| Ticket Prefix | The start of its ticket ids, like SP in SP-12: capital letters and digits. | `page-projects.mjs:439` | keep: a format rule |
| Web Address | Optional. Starts http:// or https://. | `page-projects.mjs:440` | shorten: placeholder "https://" |
| Logo | Optional. An image's web address, starting http:// or https://. | `page-projects.mjs:441` | shorten |
| GitHub Repository | Optional. Where its pull requests live: owner/name, like my-org/my-app, or its https://github.com/ address. (`REPO_HINT`, `:408`) | `page-projects.mjs:442` | i icon |
| Alert Email | Where hand-over alerts for this project go. Empty: the tracker's default address. (`ALERT_EMAIL_HINT`, `:411`) | `page-projects.mjs:443` | i icon |
| Alert Phone | For iMessage alerts, e.g. 801 555 0123, or +44 20 7946 0000 outside the US. Empty: no texts. (`ALERT_PHONE_HINT`, `:412`) | `page-projects.mjs:444` | i icon |

## Edit Project

Same helper; the calls are at `:508` to `:517`.

| Field | Exact words | Where | Recommendation |
| --- | --- | --- | --- |
| Slug | It cannot change: every ticket's id is built from it. | `page-projects.mjs:509` (words at `:504`) | remove: the box is disabled |
| Ticket Prefix | It cannot change: every ticket's id is built from it. | `page-projects.mjs:510` | remove: the box is disabled |
| Web Address | Optional. Starts http:// or https://. | `page-projects.mjs:511` | shorten |
| Logo | Optional. An image's web address, starting http:// or https://. | `page-projects.mjs:512` | shorten |
| GitHub Repository | Same as New Project. | `page-projects.mjs:513` | i icon |
| Alert Email | Same as New Project. | `page-projects.mjs:514` | i icon |
| Hand-Over Email | Email a hand-over to the Alert Email (or the tracker's default address) when a ticket waits on you. Off: no email; the list shows it. | `page-projects.mjs:516` (words at `:415`) | i icon |
| Alert Phone | Same as New Project. | `page-projects.mjs:517` | i icon |
| Overview | Optional. The project in your own words, shown on its Overview page. Markdown works, like a ticket's description: **bold**, [a link](https://example.com), - lists. | `page-projects.mjs:519` (words at `:418`) | i icon |

## Set Up a Project

Drawn by `renderSetupForm` (`tracker/web/render-projects.mjs:152`). The line
under each label is the wizard's own question, shown only when it differs from
the label; a list field adds "Commas between; "none" for none." The words live
in `scripts/onboard/onboard.mjs:184` (`DANE_FIELDS`) and
`scripts/onboard/fromClickup.mjs:60` (`CLICKUP_FIELDS`).

| Field | Exact words | Recommendation |
| --- | --- | --- |
| Project Name | Project name, as the tracker shows it | remove: the label says it |
| GitHub Repository | GitHub repository, as owner/name | shorten: "owner/name" |
| Ticket Prefix | Ticket prefix (the start of every ticket id) | i icon |
| Merge Phrases | Merge phrases, the words that mean "merge this". Commas between; "none" for none. | i icon |
| Lanes That Merge Without You | Lanes that may merge without you. Commas between; "none" for none. | i icon |
| Extra Protected Files | Extra protected files, beyond the usual list. Commas between; "none" for none. | i icon |
| Bus Project | Does it raise its alarms on a bus, a Team chat ticket in its own queue? (yes or no) | i icon |
| Repository Visibility | Visibility of the GitHub repository if the setup has to make it (private or public) | i icon |
| What the Project Is | What the project is, in two or three sentences, for its CLAUDE.md | shorten |
| ClickUp Loop Queue List (ClickUp projects only) | Does this project already run a loop on ClickUp? Its Loop Queue list id (digits), or blank for no | i icon |
| Your ClickUp User Id (ClickUp only) | Your own ClickUp user id, so your old comments are filed under you (the old loop's scripts/clickup.mjs names it) | i icon |
| Old Loop's ClickUp User Id (ClickUp only) | The old loop's ClickUp machine user id, so its comments are filed under the loops (the old loop's scripts/clickup.mjs names it) | i icon |
| Other ClickUp Lists (ClickUp only) | Other ClickUp lists to keep a copy of, as list ids. Commas between; "none" for none. | i icon |

The answers file keeps the longer wording for the command-line wizard, so
shortening here means a form-only wording, not an edit of `DANE_FIELDS`.

## Set Up a Project: form notes

| Where | Exact words | Source | Recommendation |
| --- | --- | --- | --- |
| Above the form | The setup runs on the Mini: after Save, its page shows the command to paste into a Terminal there, and follows every step. A tracker project with no GitHub repository? New project. | `tracker/web/page-projects.mjs:585` | i icon; keep the New Project link |
| Under the last box | Its slug, in every address and file name: <slug> | `tracker/web/page-projects.mjs:588` | keep: it shows a value, not an instruction |

## Left out

Every `class="hint"` element in `tracker/web/` is above or here.

Read and found to hold no standing form instruction (beyond what is listed
above): the Topics page's Add Topic and Add Tag forms (labels only; the
sentence under its heading, `render-topics.mjs:103`, describes the page, not a
field); Reporting's scope form (`page-reporting.mjs:163`, filters only; its
notes at `:156` and `:173` report a state); Usage's Add Usage, edit and filter
forms (labels only; `render-usage.mjs:240` and `:251` describe the page);
Tasks' filter bar and list-row selects (`render-tasks.mjs`, labels only); the
list page's answer forms (`render-mlist.mjs:122` and `:172`, buttons and
labels only); Settings' pipeline controls (`page-settings.mjs:43` describes the
tab, not a field). Page descriptions are left out on purpose: the scope here is
instructions inside a form.

| Where | Words | Source | Why left out |
| --- | --- | --- | --- |
| Users, Roles table | each role's description, `class="hint quiet"` | `tracker/web/page-users.mjs:70` | a table cell describing a role, not a form instruction |
| Tasks list filter | Pick a project first | `tracker/web/render-tasks.mjs:159` | a status word on a disabled filter, not a standing instruction |
| `field` helper | `${hint}` | `tracker/web/page-projects.mjs:404` | the drawing code; its calls are listed under New Project and Edit Project |
| `renderSetupForm` | `${hint}` | `tracker/web/render-projects.mjs:152` | the drawing code; its fields are listed under Set Up a Project |
