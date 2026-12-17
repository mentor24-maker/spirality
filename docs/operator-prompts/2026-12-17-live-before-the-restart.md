## 2026-12-17: A ticket said Live before the Mini was running its change

A thread run by hand from Spirality's folder on the MacBook.

1. > SP-614 is supposedly live. Why can't I see the change, event with a hard reload?

   Led to: the likely cause. [SP-614](http://mac-mini.local:4180/t/SP-614), "Replace Recent Tasks with Weekly Reports in Reporting", was merged and marked Live at 11:11:06 AM, but the tracker restarted onto the new code at 11:12:41 AM (Mountain time). In between it still served the old page, so a hard reload could not help. By about 11:14 AM the page being served matched the merged code. The session offered to file a ticket for the gap.

2. > yes, file the ticket

   Led to: [SP-617](http://mac-mini.local:4180/t/SP-617), "A tracker change says Live before the Mini is running it: move the ticket to Live only once the restarted tracker serves the new code". Also a correction: the session had said the relay did the restart, and the log showed it was the intake lane.

3. > /close-check

   Led to: the finding that this log was the one thing missing, and that the test copy of the tracker from SP-614's review (`node tracker/demo.mjs`) was still running on the Mini after its worktree had been deleted.

4. > yes, do both

   Led to: the leftover test tracker stopped on the Mini, and this file, on [SP-619](http://mac-mini.local:4180/t/SP-619), "The thread on why SP-614's change did not show is missing from the prompt log: add its prompts".
