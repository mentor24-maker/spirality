## 2026-12-15: The relay kept stopping before its passes finished

1. > Relay keeps stopping before its passes finish since 9:49 am

   Led to: [SP-597](http://mac-mini.local:4180/t/SP-597), "The relay stops before its END line once a swept project has a bus: hand the sweep's empty flag list on safely". The relay log on the Mini showed every pass since 9:49 AM ending on `pflags[@]: unbound variable` in the worktree sweep: Normie's manifest had gained a `busProject` at 9:37 AM, which left the sweep with an empty flag list that bash 3.2 refuses under `set -u`. The relay's own work (merges, hand-backs, watchdogs) had still run on every pass. Written up in [the work log](../work-log/2026-12-15-relay-stops-before-end.md).
