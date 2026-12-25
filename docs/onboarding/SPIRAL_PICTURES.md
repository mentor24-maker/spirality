# Setting up Spiral Pictures: how it went

Spiral Pictures is an app for managing and viewing photos and videos. It is
the first project set up with the wizard's own steps for making the GitHub
repository, storing the database's keys and making the Vercel project, and
with its cost check. Before these, all of that was done by hand
([REEL_SPINNER.md](REEL_SPINNER.md)). The work was SP-716, "Onboard Spiral
Pictures onto Spirality with the new wizard", done on 2026-12-24 by a session
started by hand, with Dane running the wizard in the Mini's Terminal.

Every fact below was checked on 2026-12-24 at about 7:00 PM MT against the
wizard's step log and state file, the tracker, GitHub and the Mini. What the
project costs is on SP-716, not here, because this repository is public.

## Where Spiral Pictures lives

| What | Value |
|---|---|
| Tracker project | slug `spiral-pictures`, prefix `PIC` |
| Repository | `spiral-pictures`, private |
| Checkout on the Mini | `~/WebApps/spiral-pictures` |
| Lanes | `com.spiral-pictures.loop-build`, `.loop-review`, `.loop-intake`, `.relay`, on `release-6` |
| Doppler project | `spiral-pictures`, config `dev`: the loop's sign-ins and the database's address and keys |
| Database and site | a Supabase project and a Vercel project, both named `spiral-pictures` |

The request asked for the prefix `SP`, which is Spirality's own. Dane chose
`PIC` on SP-716's card, before the wizard ran.

## What the wizard did

`npm run onboard -- --project spiral-pictures`, run three times between 4:41
and 5:01 PM MT: 20 minutes, 10 of them waiting for the merge.

| Step | Outcome |
|---|---|
| answers, look | The answers file was written by the session beforehand; nothing was BLOCKED |
| repo, start, clone, settings | Done in under 15 seconds: the repository made, its first commit pushed, the checkout and the settings file |
| signins | **Failed twice**, then done on the third run (below) |
| database | Found the project Dane had already made, and stored its address and two keys. No charge from this step: it was already there |
| hosting | Showed its estimate, stopped for Dane's yes, then made the Vercel project and set the three database values for the live site |
| bus | Skipped: the project has no bus |
| copy, lanes | The setup pull request, green; `release-6` named; four lanes loaded; PIC-1 filed |
| merge | Merged at 5:00 PM MT on Dane's word to the session |
| protect | Finished with a note: GitHub will not lock `main` of this private repository |
| checkout | Back on a clean `main` |

The `domain` step did not run: it was not in the wizard yet (SP-713 merged
later that day). A domain was attached to the site afterwards, by hand.

## Where it stopped

**The Doppler workplace was full.** `doppler projects create` answered
that the workplace had reached its limit of projects, on two runs. Nothing
made before it was lost. One of the projects was Doppler's own sample,
`example-project`, which nothing used; the session deleted it on Dane's yes
and the third run went through. **The workplace is full again**, so the next
new project stops at the same place until a project is removed or the limit is
raised.

## What was Dane's

- The decisions: the prefix, the GitHub owner, private, where the database
  goes, and what the project is.
- In the browser, before the run: making the Supabase project, and one access
  token each for Supabase and Vercel, saved in Spirality's Doppler project.
- In the Mini's Terminal: the command, a yes to the sign-ins, one to the
  database keys and one to the hosting cost.
- The merge word for the setup pull request.

## What the wizard got wrong

Each is for a later ticket; none was fixed here.

1. **The look does not see a full Doppler workplace.** It lists the Doppler
   projects already, but passed with no free place, and the run failed at the
   sign-ins, after the repository was made.
2. **The setup ticket has no words of Dane's.** PIC-1's `Asked` says `not
   recorded: the setup was started without Dane's words passed in`.
3. **The settings file lists Spirality's own protected files**, naming folders
   the new project does not have.
4. **The project's `CLAUDE.md` spells out the Mini's folder path.**
5. **The `verify` workflow pins its Node version** instead of reading the
   `.nvmrc` the start step writes, and sets no read-only permissions.
6. **The `spirality-setup` branch is left behind**, on GitHub and in the
   checkout. The pull request was merged by a session, not the relay, and
   nothing deleted the branch, so the checkout step rightly kept its copy.

Items 3 to 5 are from the review of PIC-1, which passed.

## Good to know for the next project

- **The wizard's Supabase token could not create tables.** It is read-only, so
  the project's first tables wait on Dane running a SQL file (PIC-3).
- **The database password is not in Doppler.** Supabase shows it only when
  the project is made, and this one was made by hand.
- **Preview links have no database keys.** The hosting step sets them for the
  live site only.

## What came next

PIC-2, "View, search, filter and sort photos and videos in Spiral Pictures",
was filed as `Requested` at 5:08 PM MT, from Dane's words on the request
behind CAS-350. It starts from the photo index already live in Phoebe. The
site was up the same evening.
