## 2026-12-25 — Show sleeping lanes as asleep in the lane status command

The lane status command (`scripts/install_loop_runner.sh --status`) used to say "a pass is working" for any lane whose runner was alive. A runner stays alive, holding its lock, the whole time it sleeps between passes, so it said that for lanes that were idle. A card even told a session to wait until no lane held a lock, which can never happen while the lanes are loaded.

Now it tells the two apart the same way the lane-move check already did (a sleeping runner's only child is `sleep`), through one shared helper. A sleeping lane says when its next pass is due, worked out from the log's last `sleeping` line, or says plainly that the time is not known (it never gives a time already past). The `wake:` line now says what is true for a working lane, a sleeping lane and a lane with no live runner. The `lock:` line still starts with `held`, `STALE` or `none`, so the onboarding reader is unaffected.

Rework: a lane asleep on a usage limit now shows its next start too. The runner writes a dated "usage limit" line every few minutes after its sleeping line, so the status command now reads the newest sleep line in the log's tail (skipping other output) instead of only the last line. A new pass or an early wake after it still means the time is not known.
