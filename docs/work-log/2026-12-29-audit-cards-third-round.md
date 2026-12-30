## 2026-12-29 — Ask Dane each month whether to audit each project (third review)

The review found three ways the monthly audit card could go wrong, and I fixed
them along with three smaller points.

- **His answer is no longer lost.** When he answers "run it" while another
  audit is running, the card waits in the queue and the relay tries again. The
  build lane used to see that waiting card, treat it as a hand-run ticket and
  ask him again, which dropped his answer. The build lane, the queue's
  empty-check and the "hung up" alarm now all leave audit cards alone.
- **A report's date must be written 2026-12-28.** The cards read the date to
  know when the last audit was. A report that wrote "December 28, 2026" was
  accepted and then could not be read, which stopped that project's cards. The
  audit command now says the form and refuses a report that uses another.
- **An answer counts for the month he gave it in.** An answer at 11:58 PM on
  January 31 that the relay closed after midnight cost the project February's
  card. The card now looks at when he answered.
- Smaller: the card step now asks the relay's own pause switch, not the build
  lane's; the merged count starts after the commit the last audit read, not at
  the start of its day; and the contract and pause message say a project's
  first card waits for its own day next month if that day is missed.
