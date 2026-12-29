## 2026-12-28 — Run an audit on the Mini: share the lane runner's sign-in code

The Mini cannot yet run an audit by itself, and the audit command will need the
same Claude sign-in, account choice and usage-limit handling the loop lanes use.
Rather than copy that code, this change moves it, unchanged, out of the lane
runner into its own file (`scripts/lib/lane_signin.sh`), which the runner now
loads. Nothing new runs and the lanes behave exactly as before. The runner's
tests now read the sign-in code from its new home, and the scratch copies they
build include the new file. The audit command itself follows as its own ticket,
on this safer footing.
