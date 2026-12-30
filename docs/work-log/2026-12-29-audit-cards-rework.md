## 2026-12-29 — Ask Dane each month whether to audit each project (review fixes)

The reviewer found that the monthly audit card could never act on an answer: the tracker stores a card with each line wrapped in bold, and the step's reader only understood the plain text, so every answer ended with "could not be read back". The reader now finds the options wherever they sit in their line, and the tests store the card the way the tracker really does, plus one test that posts a card through a real scratch tracker at every recommendation.

Two smaller fixes. A project that has never had a card now waits for its own day of the month, so the ten projects' first cards are spread out instead of all arriving the first evening (a project held back by the 28-day gap after an audit is unchanged). And a card moved to Live whose outcome failed to save now has it set on the next pass.
