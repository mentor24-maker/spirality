## 2026-12-17 — Loops ask Dane to report a step they could check themselves: check it and move on without asking (#547)

When a ticket asks Dane to save a key in Doppler, the card can now carry one
extra line, `Check: secret NAME`, naming the key. The relay looks in the
project's own Doppler on every pass (names only, never the value). The moment
every named key is there, it moves the ticket back to the queue (or to Rework
if it has an open pull request) and leaves one `CHECK PASSED:` note. Dane no
longer has to reply "saved" for something the machine can see.

The line is refused where a click must stay his: cards with choices, a merge,
Close, money or something that cannot be undone. `ask` also refuses a card
whose key is already saved, and a card that links the Doppler dashboard with no
check line (or `Check: none` and a reason). His own answer, a hand-held ticket,
a merged pull request and Doppler being unreachable all stop the check from
moving anything, and a ticket he parks again by hand is not released twice by
the same card.
