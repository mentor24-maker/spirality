# StarCaster's watchdogs: which ones Spirality takes

A **watchdog** is a small scheduled check that looks for something gone wrong
and says so on the bus (`docs/TRACKER_MVP.md`, "The bus"), staying quiet
while all is well. StarCaster has about twenty of them, built before
Spirality had a name, so they only ever watch StarCaster. WaveCenter, Normie,
PressPlay and Spirality itself have none: if one of their lanes dies, nothing
says so.

This list is phase 3 of [PLAN.md](PLAN.md) (SP-260). It sorts every one of
StarCaster's watchdogs into one of two kinds:

- **pipeline**: it watches the loop itself (lanes, tickets, merges, runners,
  the machine they run on). These move into Spirality, set from the project
  config, so every project gets them.
- **app**: it watches StarCaster the web application (site imports, the live
  database, AI keys, client sites). These stay in StarCaster and post through
  Spirality's `bus-post`.

The slices that move them build from this table: SP-266 (heartbeat),
SP-267 (stale ready, stale answer), SP-268 (throughput, failed-job report,
checkout currency), then SP-269 has the setup wizard give every project the
lot ([ONBOARDING_A_PROJECT.md, "The pipeline watchdogs"](ONBOARDING_A_PROJECT.md#the-pipeline-watchdogs-sp-269)). A pipeline row with no ticket says why, with Dane's answer ([Seven questions](#seven-questions)).

Where it was read: StarCaster's `main` at commit `e825945`, the schedule's
own wake ([run_bus_relay.sh](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/run_bus_relay.sh),
every line it runs, in order), then the jobs on their own schedules (pulse,
weekly report) and the review gate. Each file link names that commit.

| Watchdog | How StarCaster runs it | What it watches | StarCaster files | Watches | Goes to |
|---|---|---|---|---|---|
| Checkout currency | `npm run checkout:current -- --check` | Whether the machine could bring its checkout of `main` up to date, naming the files that blocked it when it could not. | [checkout_currency.mjs](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/checkout_currency.mjs), [checkoutCurrency.js](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/lib/checkoutCurrency.js) | pipeline | Moved (SP-268): `npm run checkout:current`, `lib/checkoutCurrency.js`; the relay runs it after its own pull on every wake. It only reports: Spirality's runners make the pull. |
| Relay interval | `scripts/bus_relay_interval.sh` (a shell line, not `npm run`) | Whether the schedule installed on the machine still wakes the relay as often as the repository says it should. | [bus_relay_interval.sh](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/bus_relay_interval.sh), [install_bus_relay.sh](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/install_bus_relay.sh) | pipeline | Not moving, by Dane's choice (Dane, 2026-11-16): the relay reads its wake time from the Settings page on every pass, so the gap this catches (the repository changed, the installed schedule did not) does not arise here. |
| Heartbeat | `npm run heartbeat -- --push-owned`, `-- --check`, `-- --stale-check --check`, and the closing `-- --beat --role bus-relay` | Whether each scheduled job is still running: every job leaves a stamp when it runs, and a job whose stamp goes stale is said on the bus. | [node_heartbeat.mjs](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/node_heartbeat.mjs), [nodeHeartbeat.js](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/lib/nodeHeartbeat.js) | pipeline | Moved by SP-266: `npm run heartbeat` ([heartbeat.mjs](../scripts/heartbeat.mjs), [heartbeat.js](../lib/heartbeat.js)) reads each lane's last pass from its log, and the relay runs it with `--check` on every wake. The roll call shared between machines stays behind (see node roles). |
| Node roles | Read by every line above (not run on its own) | Which machine may run which job, so two machines never run the same lane and the heartbeat knows whose stamp to read. | [nodeRoles.js](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/lib/nodeRoles.js) | pipeline | Not moving, by Dane's choice (Dane, 2026-11-16), until lanes run on a second machine: every Spirality lane runs on the Mini, so there is nothing to divide; SP-266 leaves it out on purpose. |
| Throughput | `npm run throughput -- --check` | Whether the loop is getting anything done: lanes that run and exit cleanly while the queue does not move. | [loop_throughput.mjs](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/loop_throughput.mjs), [loopThroughput.js](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/lib/loopThroughput.js) | pipeline | Moved (SP-268): `npm run throughput`, `lib/loopThroughput.js`; the relay runs it on every wake, reading at most once an hour. |
| Stale ready | `npm run stale-ready -- --check` | Tickets stuck in `Ready to launch`: approved but not merged (a red check, a dead merge step). | [stale_ready.mjs](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/stale_ready.mjs), [staleReady.js](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/lib/staleReady.js) | pipeline | Moved (SP-267): `npm run stale-ready`, `lib/staleReady.js`; the relay runs it on every wake. |
| Stale answer | `npm run stale-answer -- --check` | Tickets in `Needs your input` where Dane has answered and the ticket still has not moved after 30 minutes. | [stale_answer.mjs](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/stale_answer.mjs), [staleAnswer.js](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/lib/staleAnswer.js) | pipeline | Moved (SP-267): `npm run stale-answer`, `lib/staleAnswer.js`; the relay runs it on every wake. |
| Worker watch | `npm run worker-watch -- --check` | Whether the live site can reach the YouTube download helper on the Mini through its public address. | [worker_watch.mjs](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/worker_watch.mjs), [workerWatch.js](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/lib/workerWatch.js) | app | Stays in StarCaster (PLAN.md keeps worker-watch there); posts through Spirality's `bus-post`. |
| Site import watch | `npm run site-import-watch -- --check` | Site Import jobs waiting over an hour with nothing picking them up. | [site_import_watch.mjs](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/site_import_watch.mjs), [siteImportWatch.js](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/lib/siteImportWatch.js) | app | Stays in StarCaster (PLAN.md keeps site import there); posts through `bus-post`. |
| Unapplied SQL | `npm run sql:unapplied -- --check` | Database changes merged into StarCaster's `docs/SQL` that were never run on the live database. | [unapplied_sql_watch.mjs](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/unapplied_sql_watch.mjs), [unappliedSql.js](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/lib/unappliedSql.js) | app | Stays in StarCaster; posts through `bus-post`. |
| Broken links | `npm run broken-links -- --check` | Links on client sites that point at a page which was deleted, checked once a week. | [broken_links_check.mjs](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/broken_links_check.mjs), [brokenLinksTicket.js](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/lib/brokenLinksTicket.js), [pageInboundLinks.js](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/lib/pageInboundLinks.js) | app | Stays in StarCaster. It writes one standing ticket, never the bus, by Dane's choice. |
| AI keys | `npm run ai-keys -- --check` | Whether each AI key the website uses still works, and which account it bills, so a key out of credit is named. | [ai_keys_check.mjs](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/ai_keys_check.mjs), [aiKeys.js](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/lib/aiKeys.js) | app | Stays in StarCaster: the keys are the website's; posts through `bus-post`. |
| Repair | `npm run repair -- --check` | Tickets the loop left stranded (a dead pass's claim, a ticket stuck mid-hand-off, a ticket that disagrees with GitHub), fixing only what the evidence proves and reporting the rest. | [repair.mjs](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/repair.mjs), [repair.js](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/builder/repair.js) | pipeline | Not moving, by Dane's choice (Dane, 2026-11-16): `pass-reconcile` already hands back a dead pass's ticket at the start of every build pass, the relay moves a ticket to Live when it merges it, and the GitHub drift step goes to reconcile (SP-354). |
| Reconcile | Run by repair as its drift step; also `npm run reconcile` by hand | Tickets whose status disagrees with GitHub, for example `Ready to launch` while its pull request is already merged. | [reconcile_clickup_github.cjs](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/reconcile_clickup_github.cjs) | pipeline | Moved in part (SP-354, Dane, 2026-11-16): `npm run reconcile`, `lib/reconcile.js`, a read-only check the relay runs on every wake, reading at most once an hour. It names any open ticket whose pull request was merged or closed straight on GitHub and posts it on the bus. It changes no ticket. |
| Machine backup | `npm run backup:node -- --scheduled` | A daily copy of what exists only on this machine's disk (its identity, launch agents, loop logs, sign-ins) into a private GitHub repository. | [backup_node.mjs](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/backup_node.mjs), [nodeBackup.js](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/lib/nodeBackup.js) | pipeline | SP-355, in part (Dane, 2026-11-16): copy the tracker's nightly backups and the Mini's launch agents to a private place off the Mini. StarCaster's sign-ins and identity files stay where they are. |
| Failed-job report | `npm run report:failure` (called by the pulse and weekly report runners, and three StarCaster app runners, when a job exits non-zero) | Says on the bus that a scheduled job failed, with the end of its log. | [report_job_failure.mjs](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/report_job_failure.mjs) | pipeline | Moved (SP-268): `npm run report:failure`; every lane runner calls it when a pass exits non-zero, except a pass the usage-limit guard read as closed by a usage limit: that is a pause, not a failure, so no alarm is posted (one dated log line says so) and the 6-hour reminder is left alone; the Pipeline Offline strip on the page says it instead. StarCaster's own app jobs (media intake, Reddit watch, Substack notes) keep calling theirs, through `bus-post`. |
| Pipeline pulse | `npm run pulse:publish`, hourly, from its own schedule (`npm run pulse` prints the same reading by hand) | The loop's flow, hour by hour: tickets moving, passes declining, pull requests and tickets that do not name each other; publishes the report and posts what needs someone. | [run_pipeline_pulse.sh](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/run_pipeline_pulse.sh), [pulse_publish.mjs](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/pulse_publish.mjs), [pulse.cjs](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/pulse.cjs), [pulse.js](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/builder/pulse.js), [pulseDigest.js](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/lib/pulseDigest.js) | pipeline | Not moving, by Dane's choice (Dane, 2026-11-16): throughput (SP-268), `wip-check` and the tracker's Reporting page already cover what it reports. |
| Weekly report | `npm run report:weekly -- --publish`, Mondays at 07:00, from its own schedule | Gathers the week's figures into a page uploaded to Google Drive, leaving room for the written summary. | [run_weekly_report.sh](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/run_weekly_report.sh), [weekly_report.mjs](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/weekly_report.mjs), [weeklyReport.js](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/scripts/builder/weeklyReport.js), [weeklyReportDrive.js](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/lib/weeklyReportDrive.js), [weeklyReportHome.js](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/lib/weeklyReportHome.js) | app | Stays in StarCaster (PLAN.md keeps weekly report content there); posts through `bus-post`. Many of its figures are loop figures, which the tracker's Reporting page already counts for every project. |
| Review gate | A GitHub check on every pull request, not a scheduled job | Pull requests about to merge without a review verdict on their ticket or Dane's word; advisory (it annotates and passes) until Dane makes it a required check. | [review-gate.yml](https://github.com/mentor24-maker/starcaster/blob/e82594523d1a15ee9df8b08e6c7667f43f915bb3/.github/workflows/review-gate.yml) | pipeline | Not moving for now, by Dane's choice (Dane, 2026-11-16): merges go only through the relay on Dane's word, and the gate is a workflow file inside each project's own repository, which goes against loop code living only in Spirality (INTEGRATION.md). |

## Running the moved ones by hand

The three SP-268 moved, from the project's checkout. Each prints a reading
and posts nothing unless `--check` is given; a post goes through
`bus-post`, read back, at most once every 6 hours per finding, and its
reminder stamps live in `<logDir>/<projectSlug>-watchdogs/`.

**Where a post goes (SP-514).** A project's own bus (`busProject`), or, for a
project with none, the tracker home project's bus (Spirality's Team chat),
with the project's name at the start of the post (`ALARM: <slug>: ...`, so the
alert phone still gets the text). The rule is `alarmBusFor` in
`lib/trackerBus.js`; the home project never falls back, and when its config
cannot be read the watchdogs refuse with "nowhere to post", as a failure.
`bus-read` is unchanged: a project with no bus reads nothing.

The relay asks this of the checkout whose watchdogs actually run (the
project's release), not of Spirality's main. A release older than SP-514
cannot post to the home bus, so for a project with no bus of its own on such a
release the relay keeps `--no-bus` and says the release "predates the home-bus
fallback", once a pass, until the project's release moves. The release step
counts only the home project's own alarms as "its lanes were loud": an
`ALARM: <other project's slug>: ...` post on the home bus never holds a move.

```bash
npm run throughput                       # queue counts, what closed each day, rework PRs; posts nothing
npm run throughput -- --check            # the same, and post to the bus if it is STALLED (an ALARM) or UNKNOWN
npm run checkout:current                 # current / behind, pulled / behind, could not pull: <why and files>
npm run checkout:current -- --check      # the same, and post an ALARM if this machine is left on old code
npm run checkout:current -- --fix        # by hand only: move untracked files main now tracks out of the way
npm run report:failure -- --job loop-build --status 1 --log ~/loop-logs/spirality-loop-build.log --dry-run
```

The relay runs the first two with `--check` on every wake
(`scripts/lib/relay_queue_watchdogs.sh`), after its pull, under a time
limit, and a failure is one line in its log that never changes its verdict.
The checkout check never pulls: the relay and the lane runners already do,
under their shared lock, and restart the tracker when a pull changes its
files (SP-150). Every lane runner calls the third when a pass exits
non-zero (`scripts/lib/lane_failure.sh`): one ALARM naming the lane, its
exit and the end of its log; the lane's next good pass clears the reminder.
A failed post exits 1 and is logged; it never stops the runner or its next
pass.

One repair comes before that pull (SP-515, `scripts/lib/stale_git_lock.sh`,
sourced by `run_relay.sh` and `loop_runner.sh`): a git process that crashed can
leave `.git/index.lock` behind, and every pull after it is refused until a
person deletes it. The runner removes that one file when it is empty, older
than 10 minutes (`STALE_GIT_LOCK_MINUTES`), no git process has the checkout as
its working folder and the tree is clean, and logs one `cleared a stale
.git/index.lock` line. Any other case leaves the lock and logs which condition
failed, so the pull is refused as before and the checkout-currency alarm still
fires. No other git lock is ever touched.

Reconcile (SP-354), the same way. It reads every open ticket's newest
`PR opened:` pull request and asks GitHub its state; a ticket whose pull
request is merged, or closed without merging, is named, and one GitHub could
not answer for is named as "could not check", never as clean. It never moves
a ticket or comments on one. Its reminder stamps, one per ticket and finding,
live in `<logDir>/<projectSlug>-reconcile/`.

```bash
npm run reconcile                        # one line per open ticket, then what it found; posts nothing
npm run reconcile -- --check             # the same, and post each finding to the bus (once per 6 hours)
npm run reconcile -- --check --dry-run   # print the post it would send, send nothing
npm run reconcile -- --check --force     # skip the once-an-hour read throttle
```

The relay runs it with `--check` on every wake, beside `stale-ready` and
`stale-answer` (`scripts/lib/relay_watchdogs.sh`); a failure is one
`[relay] the reconcile check FAILED` line that never changes its verdict.

## The outside check-in (SP-450)

Every watchdog above, and every text message, is sent by the tracker on the
Mini. If the Mini loses power, network or disk, or the tracker stops, none of
them can be sent, and the silence looks like "all quiet". The outside
check-in is the one watcher that does not run on the Mini: a
"dead-man's switch", a service on the internet that expects a ping every so
often and texts or emails Dane when the pings stop.

**What it covers.** On every relay wake, `scripts/heartbeat.mjs --check`
sends one ping (a plain web request, 10-second limit) to the check-in
address, but only when the tracker's Settings page answered that wake. So
the pings stop, and the outside service raises its alarm, when the Mini is
off or offline, its disk is too full to run the relay, the relay's schedule
stopped, or the tracker is down. Only the tracker's home project pings (one
machine, one check-in); every other project's heartbeat prints one line
saying the home project's relay does it.

**The key.** The address lives in the home project's Doppler under the key
its manifest names in `checkInUrlKey` (default `CHECKIN_URL`;
[PROJECT_MANIFEST.md](PROJECT_MANIFEST.md#checkinurlkey)). Anyone holding the
address could ping in the Mini's place and hide an outage, so it is a secret:
the heartbeat reads it through the Doppler wrapper and never prints it.

**Every wake says one line** in the relay's log:

- `check-in: pinged`
- `check-in: not set up (no CHECKIN_URL in Doppler)`: nothing is sent until
  the address is in Doppler
- `check-in: not sent (the tracker did not answer this wake ...)`
- `check-in: FAILED (<why>)`: the service did not answer, answered with an
  error, or Doppler could not be read. The reason never holds the address.

A failed or missing check-in never fails the relay pass and never changes
the lane and disk checks or their exit code.

**Turning it on (Dane, once).** This needs a browser sign-in and a secret
value, so it is his:

1. Sign up with a check-in service (Healthchecks.io and Cronitor both have
   free plans) and make one check.
2. Set its "no ping for" window to about twice the relay's wake time on the
   Settings page (the relay wakes every 10 minutes by default, so about 20
   minutes), and its alert to his phone or email.
3. Copy the check's ping address into the project's Doppler on the Doppler
   dashboard (never by a command, `DOCTRINE 4.1`) under `CHECKIN_URL`.
4. Within one relay wake the log says `check-in: pinged`, and the service's
   page shows the ping.

By hand: `npm run heartbeat` prints `check-in: not sent (only a --check run
pings)` and sends nothing; `npm run heartbeat -- --check` sends the ping and
posts any lane or disk alarm that is due, as the relay does.

## A restart after a crash (SP-512)

When the Mini restarts itself after a kernel panic, macOS leaves a report
(`panic-full-<date>-<time>.panic`) in `/Library/Logs/DiagnosticReports/`. The
heartbeat reads that folder on every relay wake (the tracker's home project
only, since every project's relay runs on the one machine) and posts one bus
line per new report: `ALARM: the Mini restarted after a crash at <Mountain
time>: <the panic's one-line reason>`. A stamp,
`heartbeat-panic` beside the lane logs, holds the newest report already told,
so each crash is said once. With no stamp, a report older than 7 days is not
told, so the first run does not page weeks late; one from the last 7 days is.

`npm run heartbeat` alone prints one `panic:` line (the newest report and its
age, or `none`) and posts nothing. A folder that cannot be read prints
`panic: cannot tell (<why>)`, never `none`, posts nothing, and never fails the
relay pass. The decisions are `lib/panicRestart.js`; the IO is
`scripts/heartbeat.mjs`.

## Jobs that did not come back after a restart (SP-513)

After a restart the Mini's background jobs should all be running again, and one
that is not is easy to miss: on 2026-12-06 Colima stayed down for over an hour
while the tracker and every lane had come back. On the first `--check` run of
a boot (the boot time is `sysctl -n kern.boottime`; the stamp `heartbeat-boot`
beside the lane logs remembers the boot already looked at) and again on the
first run 15 minutes after it, the heartbeat reads every job in
`~/Library/LaunchAgents` with `launchctl print gui/<uid>/<label>` and judges
each `RunAtLoad` job: running, or finished with last exit 0, is back; stopped
with another exit, never started, or not loaded at all is not. One bus line per
boot: `ALARM: after the Mini restarted at <Mountain time>, these jobs did not
come back: <label> (last exit <n>), ...`. The 15-minute look names only a job
not named before, and posts one closing line when everything named has come
back. Nothing is posted when all are back.

Colima is also asked directly (`colima status`), whenever a Colima job is
installed, because its job can exit 0 while the machine under it is down. A
failing status names `colima` with the first line of its error.

A job whose `launchctl print` text does not have the lines the parser needs is
named as `cannot tell`, never counted as fine, since the output differs between
macOS versions. The tracker's home project only checks. `npm run heartbeat`
alone prints one `after restart:` line (when the Mini booted, and which jobs are
not back, or `all jobs back`) and posts nothing. This only tells: it restarts
nothing, and fixing Colima's own start is StarCaster's. The decisions are
`lib/bootRecovery.js`; the IO is `scripts/heartbeat.mjs`.

**A damaged launch file is named (SP-572).** A job that is not loaded is
judged from its launch file, which is first checked with `plutil -lint` and
then read as XML with `plutil -convert xml1 -o -`, so a binary one reads too.
A file that is not a valid property list, or is not a dictionary with a
`Label`, is named as not back: `not loaded, and its launch file is damaged:
<what plutil said>`. A file that cannot be read, or that `plutil` could not
check, is `cannot tell`. A good launch file without `RunAtLoad` set to true is
a scheduled job and is not judged. Both calls only read (`DOCTRINE 6.27`).
Why: on 2026-12-08 WaveCenter's review lane was not loaded after the 8:42 AM
restart, because its launch file had been overwritten with one line of JSON,
and the check, which then only searched the file's text for `RunAtLoad`,
printed `all jobs back` on both of its looks.

**It does not look when the desktop session ends without a restart.** Then
the boot time has not changed, and the relay that runs the heartbeat has
stopped with every other lane. Only the outside check-in above covers that
case.

## The memory recorder (SP-523)

Not a watchdog (it posts nothing): a flight recorder for the Mini's freezes
(`docs/MINI_CRASHES.md`, step 5). `com.spirality.memory-recorder`, a launchd job
installed once per machine with the tracker and its backup, runs
`scripts/memory_recorder.sh` at load and every 60 seconds. Each run appends one
block to `<logDir>/<lane>-memory-readings.txt` (on the Mini
`~/loop-logs/spirality-memory-readings.txt`): the time in Mountain time and the
uptime, then `memory_pressure`, `vm_stat`, `sysctl vm.swapusage`,
`kern.memorystatus_level`, the 10 biggest processes by memory and every process
in disk wait (state `U`). The file is not a `*.log`, so the nightly log trim
leaves it; the script keeps the newest 1,440 blocks (about a day) and never
more than 20 MB. `sync` runs before it exits, so a block written before a freeze
survives the restart. A second run over a stuck first does nothing. Read it
with `tail -n 400 ~/loop-logs/spirality-memory-readings.txt`. The installer's
`--status` lists the job and its newest reading; boot recovery judges it like
any `RunAtLoad` job (finished, last exit 0, between minutes is back). The alarm
on low memory is the next section.

## The low-memory alarm (SP-525)

The heartbeat (`scripts/heartbeat.mjs`, run by every relay pass) watches memory
the way it watches the disk. Every run prints one line, e.g. `memory: 34%
available (warning below 20%, alarm below 10%), swap 1.2 GB used: ok`. The
number is the share of memory the system counts as available
(`sysctl -n kern.memorystatus_level`, the "System-wide memory free percentage"
that `memory_pressure` prints); raw free pages are not used, because macOS keeps
them near zero on purpose. With `--check` it posts one warning below the
Settings page's Memory "Warning Below (%)" (default 20), one post starting
`ALARM:` below "Alarm Below (%)" (default 10, which the tracker texts), each
level at most once every 6 hours, and one closing line when memory is back
above the warning limit. A post that fails is not marked as said, so the next
wake tries again. A failed read prints `memory: cannot tell (...)`, posts
nothing and changes no record. Only the tracker's home project's relay watches
it (the disk check's own rule); the others print one line saying who does. It
only tells: no job is stopped or restarted. The recorder's log above holds the
picture of what was using the memory. The defaults are 20 and 10 because the
recorder's log had under a day of readings when this was built; once it has
a few days, set the limits from it on the Settings page, no code change needed.

## The weekly digest of outliers (SP-524)

Not an alarm: a plain post, never starting `ALARM:`, so it is never texted. The
tracker server (`tracker/weeklyDigest.mjs`) posts it once a week, on Monday by
Mountain time, as a comment on each project's "Team chat" ticket (a project
with none has no bus and gets none), covering the Monday to Sunday before. It
runs when the server starts and every hour after, in the Dev Progress
Reports' pattern, and records the week (`weekly_digests`) only after the
comment is read back: a restart never posts it twice, and a post that did not
land is tried again the next hour and says it was posted late.

It names, by id and exact title:

- every ticket that spent more than 3 times its stage's median in Requested,
  Queued, Building, In review or Rework, with the stage and how long. A ticket
  still sitting in the stage at the week's end counts ("still there at the week's end"), even if it moved minutes later, so one stuck in Building
  or In review shows up weekly; the quiet-ticket alarm (below) is what says
  so within hours, and `throughput` watches the queue as a whole. A stage's median needs 3 finished stretches, and a stretch under an
  hour is never named, so a tiny median cannot make noise;
- the send-back rate (reviews that ended in Rework, out of reviews that ended)
  and every ticket sent back more than once;
- per lane, the failed passes and time-limit stops on record (SP-526): lane
  failure notes and "Time limit" notes on tickets, and failed-pass ALARMs on
  the bus. They are minimums and can overlap, and the post says so;
- the five tickets that used the most Claude tokens, with their models, and
  one line summing the usage that named no ticket. Tokens only, no dollars.
  High usage alone makes a week unusual only when a ticket used over 3 times
  the median ticket (3 tickets or more).

A week with none of that is one line saying so, plus the link to the Reporting
page, so silence always means the digest itself broke. Dane's two stages are
left out; `stale-answer` and `stale-ready` watch them. It reads what the
tracker already holds and uses no Claude quota.

## A ticket gone quiet (SP-631)

`npm run quiet-ticket` (`lib/quietTicket.js`, `scripts/quiet_ticket.mjs`) is
the per-ticket alarm for a ticket held in Building, In review or Rework with
no comment and no status change for longer than the line. The relay runs it
with `--check` on every wake, after the other three ticket watchdogs, under
the same time limit; a failure is one `FAILED` line and never changes the
relay's verdict. It reads at most every ten minutes.

It was built for RS-14 on 2026-12-17: a hand-run session moved it to Building,
nothing was said for about 4.5 hours, and 18 StarCaster tickets waited on it
through `Waits on:` lines. `pass-reconcile` only hands back a ticket a lane
claimed, and the weekly digest speaks on Mondays.

- **The line** is the Settings page's **Quiet After (Hours)** under "Quiet
  Ticket Alarm" (`quiet.hours`, SP-632): whole hours, 1 to 48, one per project.
  The default is Building's number in `lib/pulse.js` (`STAGE_THRESHOLDS`, 2
  hours), so nothing changes until he moves it. The check reads it through
  `npm run clickup -- settings` on every run and prints it on its first line
  (`quiet-ticket: using quiet.hours=6 (from the Settings page).`). A settings
  read that fails uses the default and says so on that line; it never silences
  the check. One number for every status and lane until a stall shows it needs
  more.
- **One post per ticket** when it goes quiet: its id and exact title, how long,
  who holds it (the author of its newest non-human comment: `loop-build`,
  `loop-review`, `hand-run`, or "cannot tell"), how many tickets wait on it,
  and the `why-stuck` skill as the next step. Said again every 6 hours while
  quiet, and one closing line when it moves.
- **Hallmarks**, each named in the record: `quiet` (past the line),
  `hand-run` (no lane will ever hand it back) and `holds-chain` (other open
  tickets wait on it, directly or through a chain of `Waits on:` lines,
  counted across every project on the tracker). A chain
  makes the post an `ALARM:` and so texted; the others are plain posts.
  Add a hallmark in `lib/quietTicket.js` as a pattern shows up.
- **The record**, `<log folder>/<project>-quiet-tickets.jsonl`: one JSON line
  per stall (ticket, status, holder, hallmarks, quietSince, foundAt,
  lastPostedAt, movedAt, and an empty `cause` for a person or a later ticket
  to fill). It is also what says a stall was already announced.
- A project it cannot read (for the waiter count) lowers the count, which the
  report says; it never hides a stall. Requested, Queued, Needs your input and
  Ready to launch have their own checks. It only speaks: it moves nothing.

## Hung-up tickets (SP-815)

The tracker itself checks every open ticket for a hang-up every five minutes
and keeps the newest answer in memory (`tracker/hangups.mjs`, deciding with
`lib/hangup.js`). It only reads: it moves, comments on and changes nothing,
and sends no text, email or bus post. The Console and the boards carry its
answer; each check logs one line (`hangups: checked N ticket(s), M hung up, K
could not be told`).

A ticket is hung up when one of these is true; the first that fits gives the
reason. The limits are named constants at the top of `lib/hangup.js`.

1. **Finished pull request, open ticket.** Its pull request is merged or
   closed and the ticket has not moved for 20 minutes after the check first
   saw that. Only a pull request recorded since the ticket last entered
   Queued counts.
2. **Pull request open, still Building.** Its `PR opened:` comment is newer
   than its move to Building and 20 minutes old.
3. **His word not acted on.** His answer, or his merge word, is in and his
   comment is 30 minutes old. The reason carries the first line of what the
   relay said since, if it said anything.
4. **Waits on something that cannot finish.** A Queued ticket whose `Waits
   on:` line names a ticket that does not exist, or something that is not a
   ticket id.
5. **Free, but for a hand-run session only.** A Queued ticket whose only hold
   is `hand-run session only`, free for 2 hours, counted from the later of its
   move to Queued and the last ticket it waited on finishing.
6. **Quiet.** In Building, In review or Rework with no comment and no status
   change for the project's `quiet.hours` setting plus one hour (`findQuiet`).

Never hung up: a ticket waiting on Dane (it keeps its orange ring), one
waiting its turn, one waiting on a ticket that is still open, one held for
shared files, one tagged `deferred`, and (rule 6) one whose lane is paused on
the Settings page, unless a hand-run session holds it. Quiet time counts from
the later of the last word on it and the lane being switched back on. A hold
for shared files is read from the tracker's stored pull request files and the
`Likely files:` lines (a pull request whose files were never recorded is not
seen). The relay's own notes never make it the holder. The usage cut-off is not read here: the server has no answer for it, so a ticket
held by the cut-off alone can still show as quiet. In a chain only the ticket
causing it is flagged, with `holdsUp`, how many open tickets wait on it.

A pull request state that could not be read raises no flag and is counted in
the log line. A check that throws is logged and the last good answer stays.

## The calls for Dane

The sort follows [PLAN.md](PLAN.md) "What stays project-specific", which
keeps site import, worker-watch and the weekly report's content in
StarCaster. Three rows are closer calls than the rest:

- **Weekly report** is sorted app because PLAN.md keeps its content in
  StarCaster, although many of its figures are about the loop.
- **Machine backup** is sorted pipeline because it backs up the Mini, which
  runs every project's lanes, although it watches nothing.
- **AI keys** is sorted app because the keys are the website's, although one
  copy lives on the Mini.

Seven pipeline rows had no ticket: relay interval, node roles, repair,
reconcile, machine backup, pipeline pulse and the review gate.
[Seven questions](#seven-questions) below asked the one thing each was
waiting on, with a recommended answer, and Dane answered all seven on
2026-11-16 (SP-330): reconcile and machine backup move in part (SP-354,
SP-355), and the other five do not move, by his choice.

## Seven questions

One question per ticketless pipeline row, in the table's order. Each can be
answered in a word or a line: **move it** (build it into Spirality for every
project), **move part of it** (and which part), or **do not move it**. Each
recommendation was checked against Spirality's `main` at commit `e03a997`.
SP-330 sent these to Dane, and he answered "all as recommended" on
2026-11-16 at 11:43 AM Mountain time; his answers are in the table's
"Goes to" column and under each question.

1. **Relay interval.** Should Spirality get a check that the relay's installed
   schedule still matches what the repository says?
   **Recommended:** do not move it.
   The schedule installed on the Mini (its launchd job, the Mac's built-in
   scheduler) only wakes the relay once a minute, a fixed figure
   (`RELAY_TICK` in `scripts/lib/loopSchedule.mjs`), and the relay reads its
   real wake time from the Settings page on every pass (`scripts/run_relay.sh`),
   so changing how often it runs never needs the installed schedule to change.

   **Dane, 2026-11-16:** as recommended: not moving.

2. **Node roles.** Should Spirality get StarCaster's list of which machine may
   run which job?
   **Recommended:** do not move it, until lanes run on a second machine.
   Every Spirality lane and the tracker run on the Mini, so there is nothing
   to divide, and SP-266's heartbeat already reads each lane's own log
   without it.

   **Dane, 2026-11-16:** as recommended: not moving until lanes run on a second machine.

3. **Repair.** Should Spirality get StarCaster's scheduled sweep that fixes
   tickets the loop left stranded?
   **Recommended:** do not move it; file a ticket only if a ticket gets
   stranded in a way nothing below catches.
   A dead build pass's ticket is already handed back by `pass-reconcile` at
   the start of every build pass, and the relay already moves a ticket to
   Live when it merges that ticket's pull request (`lib/relayLane.js`), which
   leaves the sweep's last step, written against ClickUp, to question 4.

   **Dane, 2026-11-16:** as recommended: not moving.

4. **Reconcile.** Should Spirality get a check for tickets whose status
   disagrees with GitHub (for example `Ready to launch` while its pull request
   is already merged)?
   **Recommended:** move part of it: a read-only check, run by the relay, that
   names any open ticket whose pull request is already merged or was closed
   without merging, and posts it on the bus.
   The relay moves a ticket only when it is the one merging, or when Dane
   answers a ticket whose pull request is already merged
   (`lib/busRelayPlan.js`), so a pull request merged or closed straight on
   GitHub leaves its ticket behind with nothing to say so, and a report that
   changes nothing is cheap and safe.

   **Dane, 2026-11-16:** as recommended: moving in part, as SP-354.

5. **Machine backup.** Should Spirality get a daily copy, off the Mini, of
   what exists only on its disk?
   **Recommended:** move part of it: copy the tracker's nightly backups and
   the Mini's launch agents to a private place off the machine, and leave
   StarCaster's sign-ins and identity files where they are.
   The tracker already backs up its database every night at 03:15
   (`tracker/backup.mjs`), but only onto the Mini's own disk, so a dead disk
   today loses every project's tickets at once.

   **Dane, 2026-11-16:** as recommended: moving in part, as SP-355.

6. **Pipeline pulse.** Should Spirality get StarCaster's hourly report on how
   the loop is flowing?
   **Recommended:** do not move it.
   Throughput (SP-268) already raises the alarm when the queue stops moving,
   `wip-check` already pairs every open pull request with its ticket, and the
   tracker's Reporting page already counts each project's tickets and passes,
   so the pulse would mostly repeat them.

   **Dane, 2026-11-16:** as recommended: not moving.

7. **Review gate.** Should every project's pull requests carry a GitHub check
   that refuses a merge with no review verdict or word from Dane?
   **Recommended:** do not move it for now.
   Spirality's pull requests merge only through the relay on Dane's word
   (`lib/mergeOnComment.js`), and the gate is a workflow file that would have
   to live inside each project's repository, which goes against loop code
   living only in Spirality ([INTEGRATION.md](INTEGRATION.md)); StarCaster's
   own copy only advises and has never been made required.

   **Dane, 2026-11-16:** as recommended: not moving for now.
