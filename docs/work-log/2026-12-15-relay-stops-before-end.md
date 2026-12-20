## 2026-12-15 — The relay stopped before its END line once Normie had a bus

From 9:49 AM MT every pass of Spirality's own relay ended with
`relay_worktree_cleanup.sh: line 245: pflags[@]: unbound variable` and no END
line, and the tracker read the lane as "keeps stopping before its passes
finish" (SP-597). The merge lane, the hand-back, the app checks and the
watchdogs all ran before the crash, so no ticket was held up. What each pass
lost was the worktree clean-up for the projects swept after Normie (Upwork
Blaster), the daily launch-file drift check, and a clean exit.

The cause was one line in the worktree sweep (SP-500). For each project it
sweeps, it builds a list of flags and hands it on. A project with no bus gets
`--no-bus`; a project with a bus gets nothing, so on an ordinary wake its list
is empty. The Mini's `/bin/bash` is 3.2, where a bare `"${empty[@]}"` under
`set -u` counts as an unset variable and ends the whole script. Until this
morning neither swept project had a bus. Normie's pull request #71 gave its
manifest a `busProject` at 9:37 AM, the Mini pulled it at 9:46 AM, and the
next pass was the first to die.

The line now uses the form the line above it already used,
`${pflags[@]+"${pflags[@]}"}`. The sweep's tests ran without `set -u`, which
is why the existing "project with a bus" test never saw it; they now run under
`set -u` as `run_relay.sh` does, and a new test sweeps two projects with a bus
and one without on an ordinary wake and checks all three are cleaned.
