## 2026-12-27 — Give each loop pass its own temporary folder, deleted when it ends

Passes used to scratch wherever they liked under `/tmp`, so nothing could tell
who made a folder or when it was finished with. On December 27 that pile
reached 16 GB and the Mini ran down to 0.7 GB free.

Now the runner makes one folder per pass under one short parent
(`/tmp/loop-pass-<user id>`), named for the lane, skill and pass, and hands it
to the pass as `TMPDIR` and `LOOP_PASS_TMP`. When the pass ends, however it
ends, the runner deletes the folder. If a program is still using it, the folder
stays, the log names the program, and the next pass of that lane tries again.
The next pass also clears any folder of its own lane that a dead pass left.
The loop skills write attachments and context documents into that folder
instead of straight into `/tmp`.

Spirality's own lanes get this first. A project lane runs a pinned Spirality
release, so each project gets it when its pin moves to a release that holds
this change. WaveCenter's own copy of the runner needs the matching change
(`scripts/lib/pass_tmp.sh` plus the four runner lines) in its own queue.

After review, three gaps were closed. The review and intake skills (and the
spec skill) now carry the same scratch-folder rule as the build skill. A
runner stopped by a signal while its pass is still running no longer deletes
that pass's folder: it stays, with the pass's process ids written beside it,
and the next pass of the lane clears it once they are gone. A failing or
hung `lsof` now means "cannot tell", so the folder is kept instead of deleted.
The runner's exit now releases its locks before it touches the folder, and the
heartbeat test keeps its pass folders inside its own scratch folder. Tests run
the real runner for a finished pass, a failed one, one stopped at its limit, a
folder in use and a stop signal mid-pass.
