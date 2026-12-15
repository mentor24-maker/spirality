# Splitting Reel Spinner out of StarCaster: how it was set up

Reel Spinner (https://github.com/mentor24-maker/reel-spinner, private) is
the video pipeline that was built inside StarCaster under the name "Studio".
It is the first project to come onto Spirality by being split out of another
one, where Normie started fresh ([NORMIE.md](NORMIE.md)) and WaveCenter moved
from ClickUp ([WAVECENTER.md](WAVECENTER.md)). This page is for the next
split: what was decided, how the work was cut into tickets, where it held up,
and what the hosting taught.

The planning and setup were done on 2026-12-13 and 2026-12-14 by a session
started by hand, with Dane doing the browser sign-ins and the secret values.
Every fact below was checked on 2026-12-14 at about 10:45 PM MT against the
tracker, both repositories on GitHub and the Mini. The thread's prompts are in
[../operator-prompts/2026-12-13-reel-spinner-own-project.md](../operator-prompts/2026-12-13-reel-spinner-own-project.md).

## What was decided

Dane, 2026-12-13:

```
I think Reel Spinner needs to be a project in it's own right with it's own Github repository, Vercel app and Supabase. The reason I've kept it under starcastter is really just because I can't afford more projects on Vercel or Supabase.
```

and, the same evening, after the costs were looked up:

```
We're going to bit the bullet now. I know this is a standalone application. And it's too much to cram into Starcaster.
```

The cost turned out to be small: GitHub and the tracker add nothing, the
Vercel plan he already pays for has no fee per project, and the database is
about $10 a month in the Supabase organization he already pays for (see "What
the database taught" below).

In the same message he said the four Alphire apps (StarCaster, Spirality,
Phoebe, Reel Spinner) will get one shared login, "along the same lines as
Google and it's apps", and asked for a note to come back to it. Nothing is
built or ticketed for that yet. It is why Reel Spinner's own sign-in (RS-5)
is a plain copy of StarCaster's, easy to replace.

## Where Reel Spinner lives

| What | Value |
|---|---|
| Repository | `mentor24-maker/reel-spinner`, private (Dane: "Ensure it is private") |
| Tracker project | slug `reel-spinner`, prefix `RS` |
| Checkout on the Mini | `~/WebApps/reel-spinner` |
| Lanes | `com.reel-spinner.loop-build`, `.loop-review`, `.loop-intake`, `.relay` |
| Doppler project | `reel-spinner`: the loop's sign-ins in config `dev` (the manifest's `dopplerConfig`), the application's database values in config `prd` |
| Database | a Supabase project named Reel Spinner, in the paid organization Alphire AI Agency, in the Oregon region. Its address is `SUPABASE_URL` in Doppler |
| The list of what moves | StarCaster's `docs/REEL_SPINNER_SPLIT.md` |

The repository is private on GitHub's Free plan, so GitHub will not lock its
`main`; the relay's merge gate is what holds
([ONBOARDING_A_PROJECT.md, item 1](../ONBOARDING_A_PROJECT.md#1-the-github-repository)).

From Spirality's folder, `npm run clickup -- queue --list reel-spinner` lists
its queue.

## How the split was cut into tickets

Dane's "yes, write up the tickets" (2026-12-13) covered the chain. Its shape
was the session's, and he saw it as a list before anything was built.

1. **The list first, in the source project.** SC-1006, "List everything Reel
   Spinner uses in StarCaster" (StarCaster #1189, merged 12/13), wrote
   StarCaster's `docs/REEL_SPINNER_SPLIT.md`: 204 files that move, 7 that are
   copied, 50 that stay, the 16 tables Reel Spinner owns, the tables it reads
   but does not own, its settings, its jobs and which machine each runs on,
   and its outside sign-ins. Every later ticket was written against that
   list.
2. **The move, in the new project's queue, one ticket waiting on the one
   before.** Each ticket copies one layer across and installs, starts and
   removes nothing, so StarCaster's Reel Spinner keeps running untouched
   until the switch.
3. **The switch, one ticket, done with Dane present and with a way back.**
4. **The removal, in the source project's queue**, waiting on the switch
   across the two queues. It drops no tables: StarCaster's `video_*` tables
   are never dropped without Dane's word.

| Ticket | Title | On 12/14, 10:45 PM MT |
|---|---|---|
| SC-1006 | List everything Reel Spinner uses in StarCaster | Live |
| RS-1 | Add Reel Spinner's Spirality settings file and verify check | Live (the setup's own, #1) |
| RS-2 | Create Reel Spinner's Supabase project | Live (Dane's browser steps) |
| RS-3 | Add the server, screen build and Vercel settings | Live (#2) |
| RS-4 | Add Reel Spinner's database tables | Live (#3) |
| RS-5 | Add the sign-in | Live (#4) |
| RS-6 | Move the stores and API routes from StarCaster | Live (#5) |
| RS-7 | Move the AI door and its settings from StarCaster | Building (#6) |
| RS-8 | Move the notes Reel Spinner's steps read | Queued |
| RS-9 | Move the worker's intake half from StarCaster | Queued |
| RS-10 | Move the worker's Reel Spinner steps from StarCaster | Queued |
| RS-11 | Move the screens from StarCaster and add the menu | Queued |
| RS-12 | Add the command that copies Reel Spinner's data from StarCaster | Queued |
| RS-13 | Add the nightly database backup on the Mini | Closed, won't do (below) |
| RS-14 | Switch Reel Spinner over to its own app | Queued, waits on RS-12 |
| SC-1029 | Remove Reel Spinner from StarCaster | Queued, waits on RS-14 |

Pull request numbers are in Reel Spinner's repository. All carry the tag
`reel-spinner-split`.

### Choices the session made in the tickets

These are not Dane's words. He was shown them on 12/14 and changed none.

- **The sign-in is StarCaster's own, copied** (RS-5), not a new kind. Every
  Reel Spinner row is stamped with a StarCaster user id, so the same ids keep
  every copied row pointing at its owner.
- **No copy of StarCaster's ticket code.** Each alarm Reel Spinner raises
  (worker stopped, Drive sign-in lost, disk low, daily AI limit hit) becomes
  an entry in `applicationChecks`
  ([PROJECT_MANIFEST.md](../PROJECT_MANIFEST.md)), run and posted by
  Spirality.
- **The same Google Drive folders and Google and YouTube sign-ins** are kept
  at the switch. Its own are a later ticket.
- **The address** `reelspinner.alphire.agency` is a proposal, used only in
  RS-14 and SC-1029.

## Where it held up, and what each taught

- **The session asked Dane to make what was already being made.** It told him
  to add a queue on the tracker's Add Project page under the slug
  `reelspinner`, and offered to make a repository of that name. He had
  already made the repository as `reel-spinner` and started the setup, which
  stood at its sign-ins step; no queue named `reelspinner` or `reel-spinner`
  existed yet. Reading `~/loop-logs/onboard/` on the Mini showed all of it.
  The rule is now in
  [ONBOARDING_A_PROJECT.md](../ONBOARDING_A_PROJECT.md#before-asking-dane-for-anything-read-what-is-already-set-up).
- **The repository was public.** A new GitHub repository made in a hurry
  often is. The session switched it to private on Dane's word and read it
  back (`gh repo view --json visibility`). Ask, never assume, and check
  before the first push of anything.
- **Ticket drafts written before the list were wrong in five places.** They
  had the media intake on the Mini (it runs on the MacBook), left out the
  disk keeper, named a module that does not exist, assumed Supabase's own
  sign-in where StarCaster has its own, and counted 13 tables where the list
  found 16. All five were caught by checking the drafts against SC-1006's
  merged list before filing. The list goes first for that reason.
- **A test step that would have stopped another project's server.** One
  draft's test steps ended with `pkill -f "node server.js"`. On the Mini that
  matches StarCaster's server too. It was replaced before filing with
  stopping only the process the step itself started (keep its number in
  `$!`). A test step on a shared machine never stops a process by name.
- **A clipboard command saved its own text as the key.** Dane was told to
  copy a database key in the browser and then run
  `pbpaste | doppler secrets set SUPABASE_ANON_KEY -p reel-spinner -c prd --silent >/dev/null && echo saved`.
  Copying that command out of the chat replaced the key on the clipboard, so
  Doppler held the command's own text and Terminal still said `saved`. The
  session found it by checking the stored value's first characters and
  length, never printing it. The order that worked: paste the command into
  Terminal **without pressing Return**, copy the key in the browser, then
  press Return. Then check what kind of value landed (its prefix and length)
  and prove it against the service it opens, before saying it is saved.
  DOCTRINE 4.1 used to say such a value goes in through Doppler's own page;
  asked which is the standing way, Dane said on 2026-12-14: "Either method is
  acceptable. We'll typically default to terminal." The rule and the order
  are in DOCTRINE 4.1 now.
- **"merge RS-3" typed in the thread merged nothing**, and did not need to:
  Dane's `merge` on the ticket had already been acted on by the relay. A
  session started by hand never merges for him
  ([LOOP_CONTRACT.md](../LOOP_CONTRACT.md)).

## What the database taught

From Supabase's own billing and transfer pages as read on 2026-12-14, and
from what its screens did that day.

- **Supabase bills by organization, not by project or login.** A paid
  organization is about $25 a month with $10 of running cost included, and
  each project in it adds about $10. So a new project in an organization
  already paid for is about $10 a month, not a new plan.
- **The free limit is two projects per login**, counted across every
  organization where that login is an Owner or an Administrator. More free
  organizations under one login do not add free projects. Supabase refused
  to move a third project into a free organization for exactly this.
- **A free organization keeps no automatic backups.** That is why RS-13, a
  nightly copy on the Mini, was in the chain while the plan was a free
  organization. Once Dane chose the paid one he said "close RS-13"
  (2026-12-14); it is closed as won't do, RS-14 waits on RS-12 directly, and
  RS-14 checks Supabase's Backups page at the switch, so the assumption that
  the paid plan covers it is proven there.
- **Transfer Project moves a project between organizations** and keeps its
  data, its address and its keys, so nothing in the application, Doppler or
  Vercel changes. Read its check screen before confirming: a GitHub
  connection on the project blocks it, and a move to a free organization
  removes paid add-ons.
- **A project made with the same name in another organization moves
  nothing.** It is a second, empty database with a different address. Tell
  the real one by its created date and its address.
- **The region box may say only "Americas"**, and Supabase then picks.
  Reel Spinner's landed in Oregon, where StarCaster's is in North Virginia. A
  region cannot be changed afterwards. The Vercel project's functions are
  set to run in Portland (`pdx1`) to sit beside it; RS-14 sets that when the
  Vercel project is made.
- **New projects get new-style keys**: a publishable key (`sb_publishable_`)
  and a secret key (`sb_secret_`). The secret key goes on the `apikey`
  header only; it is refused as an `Authorization: Bearer` value. They are
  kept in Doppler under the names StarCaster's code already reads,
  `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`.
- **The database password** is only in Dane's password manager. It is needed
  once more, at the switch.

## Still open

- **The shared login** across the Alphire apps: a note only.
- **Normie's and PressPlay's databases** were moved by Dane on 2026-12-14
  into a free organization, to make room. Normie's own health check answered
  after the move; PressPlay's site loaded and its database address answered,
  with no proof of a live read. Neither has automatic backups there. That
  belongs in each project's own docs and queue.
- **WaveCenter's database** stays in the paid organization: the free limit
  above stopped its move.
