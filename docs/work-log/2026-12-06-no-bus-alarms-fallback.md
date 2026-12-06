## 2026-12-06 — A project with no bus still has its alarms heard (#439)

Phoebe's relay failed every ten minutes for twelve hours and nobody was told,
because Phoebe was set up without a bus and every alarm had nowhere to go. Now
a project with no bus of its own sends its alarms and the relay's notices to
Spirality's own Team chat, each starting with the project's name (an alarm
reads `ALARM: phoebe: ...`, so Dane's phone still gets the text). The relay no
longer skips the heartbeat and ticket watchdogs for such a project, and its log
says where its alarms go instead of calling the silence "expected". A project
with a bus behaves exactly as before; reading the bus is unchanged. If even
Spirality's bus cannot be found, the pass now says so as a failure.

**Review round 1.** Review found two gaps and they are fixed. The relay now asks whether a project can post an alarm of the checkout whose watchdogs really run (its release), so a project still on an older release keeps its quiet skip, with one plain line saying so, instead of logging four failures every ten minutes. And the release step now ignores alarms that carry another project's name, so one project's alarm can no longer hold every project's move. Posts to the home bus also get the project's name in every path, and a project not on the tracker is told it has nowhere to post.
