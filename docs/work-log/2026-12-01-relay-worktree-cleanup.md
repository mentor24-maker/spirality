## 2026-12-01 — Clear finished worktrees on the Mini and schedule the cleanup (#394)

Every time a loop builds or reviews a ticket, it makes a full working copy of
the project (a "worktree") to work in. Nothing ever removed them afterwards.
Over a few weeks hundreds piled up, and on 30 November they filled the Mini's
disk, which stopped the relay for about 40 minutes.

A clean-up command already existed that picks out the finished copies and
removes them safely. It never touches one with unsaved work, one that was
never pushed, or one whose pull request is still open. Nothing ran it on a
schedule, though. Now each project's relay runs it once a day. A small file
in the log folder remembers when it last finished, so the other wakes that
day skip it. A run that is cut off or never gets going is tried again on the
next wake. The
relay log gets one line with the counts (removed, kept, failed), and the
detail for each worktree goes in its own log file.

A practice run on Spirality's own folder found 559 finished copies it would
remove and 9 it would keep. The first real run should clear the backlog on
every project.

Review caught one danger before it shipped: run every day beside the loops,
the clean-up could meet a copy a loop had only just made, or one it was still
using, that already looked finished. With Dane's OK the clean-up's own rule
changed: a copy made or last used in the past six hours is never removed, and
neither is one whose age cannot be read. A run where git refuses one copy (a
locked one, say) now still counts as the day's run, instead of starting the
whole clean-up again every ten minutes.
