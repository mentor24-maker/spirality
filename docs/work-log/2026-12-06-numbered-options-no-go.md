## 2026-12-06 — Don't provide a Go button if it is a multi-choice option (#PR)

The ticket page showed a single Go button on a card that asked Dane to choose
between numbered options (CAS-94: "1. Park it", "2. Split it"). Two things were
wrong. The Go button only checked that the card quoted the word "go" somewhere,
not whether the card offered options; and the page only recognised lettered
options (A, B), never numbered ones.

Now the ticket page shows Go only when the phone page would, so a card with
options never gets it. Numbered options are read as a choice when the card's
"Your move:" line names at least two of the numbers ("Reply with 1 or 2"), so a
numbered checklist is not mistaken for a choice. Both pages show the Your Answer
dropdown, and Send posts the number. Lettered options and intake cards behave as before.
