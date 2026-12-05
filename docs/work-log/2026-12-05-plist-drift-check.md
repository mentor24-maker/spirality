## 2026-12-05 — Warn when a job on the Mini runs an older command than the installer now writes (#427)

The Mini runs its background jobs from small settings files (plists) that only the installer writes. When we changed what the installer writes, nothing told us the Mini was still running the old one. That is how the nightly backup kept running its old command on 12/1 while its fix was marked Live, so the log trim and the backup-failure alarm never ran.

Now there is a check. `install_loop_runner.sh --status` prints one `command:` line per job saying `up to date`, or `OUT OF DATE` with the old command, the new one and the exact command that updates it (a plain install for a desktop job, the `sudo` one for a system service). Once a day the relay posts one warning on the bus naming each out-of-date job, says nothing when all match, and does not repeat the same warning the next day. Only the command is compared, so a different time or setting never raises it.

Nothing reruns the installer: that stays a step Dane takes on the Mini. First read on the real machine already shows one honest finding: the relay's installed job lacks `--tick`.
