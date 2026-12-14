## 2026-12-13 — A sync lock left with no owner blocks every pull for good: clear an ownerless lock and say so when pulls keep being skipped (SP-590, slice 2)

The relay takes a shared "sync lock" before it pulls the latest code. When another job held that lock for too long, the relay only wrote one quiet line in its log, and the checkout watchdog kept saying the next pull would catch things up. On WaveCenter that went on for twelve days.

Now the relay keeps a tally of how many passes in a row gave up on the lock, and the checkout watchdog reads it. Until about ten passes in a row, it says the pull was skipped because the lock was held, never "the next pull brings it level". At ten, it posts one alarm to the bus naming the lock folder and how long pulls have been skipped (the usual six-hour limit stops it repeating). One pass that gets the lock clears the tally. A pass that pulls normally reads exactly as before.
