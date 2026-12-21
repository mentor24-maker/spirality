## 2026-12-21 — Sweep day-old test leftovers from the Mini's temporary folder

The Mini's temporary folder had grown to more than 266,000 entries, about 3 GB,
because tests and a few scripts make folders there and never remove them.
Other programs share that folder, so it can never be cleared wholesale.

Spirality's relay now sweeps it once a day. It removes an entry only when its
name is one of the name starts the loops' own code makes (Spirality's own list,
plus an optional list each project can write in its manifest), followed by the
random six-character ending those folders get, and only when it is this user's,
not a link, untouched for 24 hours and not open in any running program.
Anything it cannot read is kept. The log says how many went, how many stayed,
how many failed and how much space came back, and names each failure. A test
reads Spirality's source and fails when new code makes a temporary folder whose
name start is not on the list. `npm run temp-leftovers -- --dry-run` shows what
would go without removing anything.
