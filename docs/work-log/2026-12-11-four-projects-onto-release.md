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
- **Not moved yet:** Normie, Upwork Blaster and PressPlay. Their settings files
  lack `"manifestVersion": 2`; tickets NO-8, UB-33 and PP-34 add it. Normie is
  already named on release-4 in the tracker but its lanes still run its copy.
- **Undo:** `npm run clickup -- release back --project wavecenter`, or
  reinstall WaveCenter's own lanes from its checkout.
