## 2026-12-01 — Find Waits-on loops so queued tickets cannot block each other forever (#405)

A ticket can say it waits on another ticket, and the build loop leaves it alone
until that one is finished. Two tickets had each been told to wait on the
other, so neither could ever start, two more were waiting behind them, and the
loop said only "still open" every time it looked. One of the stuck tickets was
the fix for a log file filling the disk.

Now the loop notices a ring of tickets waiting on each other, says so in one
plain line, and lets the oldest ticket in the ring go first; the others wait
for it as before. Nothing in any ticket is rewritten. Changing a ticket's
description so that it would close such a ring is refused, with the ring named
and the ticket to take off its waiting line.
