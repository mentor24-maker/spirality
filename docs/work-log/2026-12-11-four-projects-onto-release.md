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
