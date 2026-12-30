# Pipeline Video

A sped-up film of tickets moving through the stages, made on the Mini for one
project, one type and a range of dates: the same three choices as the Reporting
page. The film ends on the same Tasks Completed number Reporting shows for
those choices.

## The command

```bash
export PATH=/opt/homebrew/bin:$PATH
cd ~/WebApps/spirality
TRACKER_DB=~/spirality-tracker/tracker.db node tracker/film/make.mjs \
  --project spirality --type fix --from 2026-12-01 --to 2026-12-14
```

- `--project <slug>`: left out, every project.
- `--type <type>`: `feature`, `fix`, `operational`, `documentation`, `ux` or
  `none` (a ticket with no type yet). Left out, every type.
- `--from YYYY-MM-DD --to YYYY-MM-DD`, or `--all`. The limits are Reporting's:
  the start is not after the end, the end has happened, at most two years.
- `--workers N` (1 to 6): parallel browsers. The default is in `make.mjs`
  (`DEFAULT_WORKERS`), picked by timing it on the Mini.

The last line is `SAVED <path>` for a film that passed its check. Anything
else exits non-zero with one plain sentence and leaves no film behind. Exit 3
means another film is being made.

## What the film shows

- Dates are Mountain time. The day edges are Reporting's: midnight at the start
  of the Start Date to the last moment of the End Date (now, when it is today).
- Tickets already open when the range begins start in the stage they were in.
  The completed count starts at zero.
- Won't Do, Duplicate and Test tickets stay on the map but never add to the
  count or to the Tasks by Day finished bars, as on Reporting.
- The caption names the project, type and dates in words. When the range
  begins before a project's exact history does, it adds "early moves are
  approximate".
- Length: 60 seconds of history for 7 days or less, rising evenly to 240
  seconds at 90 days or more, plus short holds at each end.

## Where films are kept

In a `films` folder beside the tracker database (outside the repository, which
is public). Each film has a small JSON file beside it: its filters, when it was
made, its closing count, its caption and its size. The newest five are kept;
older ones are removed only after the new film has passed its check, and only
files this command made (the JSON says so).

`films/status.json` is the progress file the Reporting button reads: `state`
(`making`, `done` or `failed`), `percent`, and on failure the `reason` in plain
words. `films/.lock` holds the running film's process id and the time that process
started, so a lock left by a dead run, or an unrelated program given the same
id after a restart, does not block the next.

## How it stays safe on the Mini

- It uses no Claude quota: Chrome draws the film and ffmpeg joins it, with no AI
  call. A film costs only the Mini's time and disk.
- It reads a **copy** of the database made with SQLite's `VACUUM INTO` (as the
  nightly backup does), never the live file.
- One film at a time. A second run stops with a plain sentence and touches
  nothing of the first.
- Low priority (`nice`), a few browsers rather than six, and a stop before
  starting when under 3 GB of disk is free.
- However it ends (finished, failed or stopped), it stops only the browsers and
  ffmpeg it started, by process id, and removes only its own working folder
  (`films/.work-<pid>`).
- A film that fails its check is never saved. The check works the numbers out
  again from the copy's own rows (`film/check.mjs`) and compares them with what
  the drawing ended on and with Reporting's figures; the video is joined and
  decoded in four quarters, with a frame either side of each join.

## The Reporting button

Reporting has a video icon beside its filter bar for admins (SP-878): it runs
the command above with the filters showing, as a separate detached process, and
reads `films/status.json` and `films/.lock` to show progress, so a tracker
restart does not stop a film. Details: `docs/TRACKER_MVP.md`, "Reporting's
Video Button". The server finds Chrome and ffmpeg by adding `/opt/homebrew/bin`
and `/usr/local/bin` to the run's PATH, since a launchd job gets no terminal
PATH. The run's own output goes to `films/last-run.log`, whose last line is the
reason shown when a run stops before it can write one.

## Lessons kept (Dane's words)

- Launch Chrome with `--use-mock-keychain`, and never give it a fake HOME: that
  made macOS show "Keychain Not Found" boxes with a harmful Reset button.
- However a run ends, it stops only its own Chromes and removes its own working
  files.
- A film that fails its check is never presented as finished.
- Stage history is exact only from 10/28 (Spirality), 11/9 (WaveCenter) and
  11/12 (StarCaster). Earlier moves are rebuilt from loop comments, so an
  earlier range is approximate. The command reads where each project's exact
  history begins from its own data (its earliest recorded status move).
- Dates are Mountain time; a time zone slip once labelled December as November.

## Timings on the Mini

Measured on 2026-12-29 and 2026-12-30 while the loop lanes were running (M4,
10 cores, 16 GB). The default is 3 browsers: 2 took half as fast again, 4 only
a little faster than 3 on the busiest machine.

| Film | Browsers | Time to make | File size | Closing count |
| --- | --- | --- | --- | --- |
| Spirality, one week | 2 / 3 / 4 | 474 s / 304 to 329 s / 261 s | 23 MB | 123 |
| All projects, Fixes, 30 days | 3 | 578 s | 43 MB | 283 |
| All Time, no filters | 3 | 1214 s | 330 MB | 3154 |
