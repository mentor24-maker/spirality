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

A second review found four more gaps. On Linux the exit clean-up counted its
own helper as a running pass, so it never deleted the folder; it now lists the
runner's children from the main shell. A folder holding an unreadable or
read-only subfolder was kept or failed to delete forever; the owner's
permissions are now restored first, once the pass is known to be over. A
process number reused by an unrelated program no longer keeps a dead pass's
folder, because each recorded number now carries the boot and start time, the
way the lane locks do. The pass's own process is recorded as soon as it starts,
so a runner killed outright no longer lets the next clear-up delete a folder a
live pass still uses. A stuck `lsof` is no longer waited on after it is killed.
Not done: on a completely full disk the check's two small scratch files may not
be made, and then the folder is kept.

A third review found four more gaps. The runner is loaded from Spirality's
folder by every project's lane, so the new folder would have reached all of
them on merge, not when their release moves. A pass folder is now made, and
leftovers cleared, only when the Spirality folder the pass runs from holds
`scripts/lib/pass_tmp.sh`: Spirality's own lane has it at once, a project's lane
gets it only when its release does (a project lane on an older release runs as
before, and clears nothing until a pass has run on a release that has it). The
permission fix now touches folders only, never a file, because a local git clone
shares object files with the original repository through hard links. Leftovers
are now cleared at the top of every turn, before the pause and work checks, so
an idle or paused lane does not keep a dead pass's folder for hours. And a
program listening on a socket inside the folder, with no other file open there,
now keeps the folder: `lsof -U` is read for the folder's path in both its
`/tmp` and `/private/tmp` forms, with the same time limit.
