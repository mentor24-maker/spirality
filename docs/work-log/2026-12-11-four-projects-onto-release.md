## 2026-12-11 — After the Mini restarts, WaveCenter, Upwork Blaster, Normie and PressPlay lanes can stay stuck because they still run an old loop copy: move them onto a Spirality release (#500)

WaveCenter's lanes now run Spirality's loop runner instead of their own old
copy, so the fix for lanes that stay stuck after a restart (#339) reaches them.

- **Release:** release-4 (its runner has the stale-lock fix, `LOCK_STALE_WHY`).
- **WaveCenter moved at 12:13 PM Mountain**, while its build, review and intake
  runners were asleep between passes. Its build, review, intake and relay
  lanes now point at Spirality's `loop_runner.sh` / `run_relay.sh`.
- **First clean pass on the release:** relay, 12:15 PM to 12:20 PM Mountain,
  exit 0.
- **Still on WaveCenter's own copy:** its `loop-handoff` lane. Spirality has no
  `loop-handoff` skill yet, so it was left loaded and untouched. It is the one
  WaveCenter lane still without the stale-lock fix.
- **Not moved yet:** Normie and Upwork Blaster. Their settings files lack
  `"manifestVersion": 2`; tickets NO-8 and UB-33 add it. Normie is already
  named on release-4 in the tracker but its lanes still run its copy.
  PressPlay moved on 2026-12-13 (below).
- **Undo:** `npm run clickup -- release back --project wavecenter`, or
  reinstall WaveCenter's own lanes from its checkout.

### 2026-12-13 — PressPlay onto release-4 (SP-584)

PressPlay's own copy refuses `"manifestVersion": 2`, and Spirality's installer
needs it, so the line and the move went together, with PressPlay's build,
review and intake lanes off in between.

- **Release:** release-4 (`git show release-4:scripts/loop_runner.sh | grep -c
  LOCK_STALE_WHY` prints 3).
- **2:04 PM Mountain:** build, review and intake unloaded
  (`launchctl bootout`) while all three runners were asleep between passes;
  no old runner left. Their last passes on the old copy started at 1:41,
  1:50 and 1:55 PM, all before the unload. The relay stayed loaded.
- **2:04 PM:** Dane's word in a hand-run session; PressPlay #36 squash-merged
  (`44716f2`): the `manifestVersion` line, `npm run clickup` through
  Spirality's door, and the two old tests that refused the line retired.
- **2:05 PM:** `release name --project pressplay --to release-4`, read back;
  `install_loop_runner.sh --project ~/WebApps/pressplay --install
  --take-over` from Spirality's folder. All four launch files point at
  Spirality's `loop_runner.sh` / `run_relay.sh`. No build, review or intake
  pass ran in the 2:04 to 2:05 gap.
- **First clean pass on the release:** relay, 2:05 PM to 2:07 PM Mountain,
  exit 0. `task-name --task PP-34` works both from Spirality's folder
  (`SPIRALITY_PROJECT=~/WebApps/pressplay`) and from PressPlay's.
- **Why it waited two days:** on 12/12 Dane's "Merge pull request 36" on
  SP-584 merged nothing. PressPlay's relay reads only PressPlay's queue, and
  build passes may not merge. A Mini restart had also reloaded the three
  lanes. A merge whose ticket is in another project's queue needs a hand-run
  session (or Dane on GitHub).
- **Follow-up:** `lib/spirality.cjs` in PressPlay carries a comment copied
  from StarCaster (SC-868, SC-905) that reads as PressPlay's history; a
  comment only, for PressPlay's queue.
- **Undo:** `release back --project pressplay` finds no earlier release
  (PressPlay ran none before) and changes nothing; `release name` can put it
  on another release. Going back to PressPlay's own copy means reverting
  #36 first (that copy refuses the `manifestVersion` line), then
  `scripts/install_loop_runner.sh --install` in PressPlay's checkout.

### 2026-12-13 — StarCaster onto release-4 (SP-589)

StarCaster's lanes were still on release-2, whose ticket tool sends the old
`kind` field. The tracker has refused that since 11/28 (SP-426), so StarCaster's
intake lane could not set a new ticket's type.

- **Checked first:** every StarCaster loop and relay launch file already names
  Spirality's `loop_runner.sh` / `run_relay.sh`, and StarCaster's
  `spirality.project.json` has `"manifestVersion": 2`.
- **4:02 PM Mountain:** `release name --project starcaster --to release-4`,
  read back (it ran release-2). Review and intake were asleep between passes;
  the build lane had started a pass at 4:02 PM on release-2, which is never
  stopped. The move takes effect at each lane's next pass.
- **First clean pass on release-4:** the review lane's 4:09 PM Mountain pass
  ran on release-4 (`last-starcaster` reads `release-4`), and the refusal
  count in `starcaster-loop-intake.log` was still 16 at 4:13 PM. Intake next
  wakes about 4:41 PM; its log should say it runs on release-4 and the count
  should stay at 16.
- **Types set (4:03 PM, each read back), taken from each spec's own `## Kind`
  line:** SC-931, SC-932, SC-941, SC-991, SC-993, SC-994, SC-1001 feature;
  SC-940, SC-979, SC-1003 fix; SC-933, SC-942 documentation. SC-990 and
  SC-992 already had one. Added after review (4:13 PM, read back): SC-934,
  SC-963, SC-999 feature; SC-946, SC-949, SC-950, SC-952, SC-962, SC-988 fix;
  SC-989 operational.
- **Second sweep (4:26 PM, each read back):** the log's 16 quoted refusals
  were only the passes that used the tracker's exact words; others wrote it
  in their own words. So every StarCaster ticket still showing `type: (none)`
  whose spec has a `## Kind` line or a "Proposed kind" was given it:
  feature SC-929, SC-930, SC-939, SC-960, SC-964 to SC-969, SC-971 and
  SC-972, SC-974 to SC-978, SC-985 to SC-987, SC-996 to SC-998, SC-1000,
  SC-1002, SC-1004; fix SC-936 to SC-938, SC-943, SC-980; documentation
  SC-951; operational SC-970. Tickets with no kind named anywhere (weekly
  reports, CI repairs such as SC-955, SC-981, SC-1005) were left alone.
- **Undo:** `npm run clickup -- release back --project starcaster`.
