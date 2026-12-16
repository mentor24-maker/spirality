## 2026-12-15: The relay kept stopping before its passes finished

1. > Relay keeps stopping before its passes finish since 9:49 am

   Led to: [SP-597](http://mac-mini.local:4180/t/SP-597), "The relay stops before its END line once a swept project has a bus: hand the sweep's empty flag list on safely". The relay log on the Mini showed every pass since 9:49 AM ending on `pflags[@]: unbound variable` in the worktree sweep: Normie's manifest had gained a `busProject` at 9:37 AM, which left the sweep with an empty flag list that bash 3.2 refuses under `set -u`. The relay's own work (merges, hand-backs, watchdogs) had still run on every pass. Written up in [the work log](../work-log/2026-12-15-relay-stops-before-end.md).

2. > merged, check the relay

   Led to: the finding that nothing had merged yet. His `merge` on SP-597 had landed at 11:41 AM, a minute after the 11:40 AM pass started, so pull request #518 was still open and that pass had died on the old line. The 11:52 AM pass read it, merged #518 and moved SP-597 to Live, and died once more itself (it had loaded the old script before the merge). The 12:04 PM pass, on the fixed code, ended `END relay — pass complete (exit 0)`.

3. > /close-check

   Led to: SP-597 and #518 checked as done: all 26 relay passes from 12:04 PM to 5:10 PM ended cleanly, with no `unbound variable` line. One correction to the answer to prompt 2, which said the fixed line would first be used at the 5:46 PM clean-up: the line runs on every pass, which is why every pass had died, so it had been in use since 12:04 PM. These two prompts were added to this file under [SP-599](http://mac-mini.local:4180/t/SP-599), "The relay thread's last two prompts are missing from the prompt log: add them", and the thread's worktree on the MacBook was removed.
