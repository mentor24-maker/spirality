## 2026-12-01 — The Console says a lane is running when its passes are dying: count a pass that never finished as failed (#402)

On 11/30 the Mini's disk filled. For about 40 minutes, every relay pass
started and then died before it could write its "finished" line. The
Console's Pipeline Stages box kept saying "Relay: running", and its tiles
said "Now". In fact nothing was moving, and four of Dane's answers sat
unacted on.

The box only counted a pass as failed if the pass finished and reported a
failure. A pass that never finished at all never counted.

Now two more cases count as failed:

- **A pass that never finished.** It started, and the next pass started
  without a "finished" line between them. Three of those in a row turn the
  lane red, just as three ordinary failures do. The header then says
  "Relay keeps stopping before its passes finish since 1:44 PM".
- **A pass that has run far longer than it ever should.** For the relay
  that is fifteen minutes: the relay stops any pass of its own after eight,
  so one still open at fifteen has died. For a building lane it is six wake
  times, and never less than three hours, because a build may run for two.
  That pass is stuck, not running, and the header says so.

While a lane's passes keep dying, the next one to start is no longer shown
as running either. So the Console's tiles stop promising "Now" for a lane
that is not getting anywhere. Healthy lanes read exactly as before.

Review sent the first version back: the relay was first given an hour, and
replaying the real 11/30 log showed the Console would still have said
"running" for the whole 40-minute outage. With the fifteen-minute limit the
same log turns the relay red at 2:10 PM, twenty minutes before it recovered.
