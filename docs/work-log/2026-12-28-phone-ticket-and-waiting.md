## 2026-12-28 — Fit Task Details and Waiting on You to phones

On a phone, a ticket's page now reads as one column: the ask, its answer buttons, the description, discussion and side details stack, and long links, code blocks and tables stay inside the page. One ticket (AL-3 in the demo) used to stretch the page to nearly 1,000 pixels wide because of a long SQL link; it now fits.

Waiting on You was a table whose ticket names were cut off at the right edge. Each waiting ticket is now a small card: project and status on the top line, the ticket's name under it, then when it last changed. Its filters stack at full width. Dialogs fit the screen and their close button is a finger tall.

All of it lives in the phone stylesheet, inside the narrow-screen query, so a computer's screen draws exactly what it did before.

After review: the filter boxes really are full width now (they had been squeezed beside their labels), a wide table in a description scrolls in its own box without splitting words, and a long project name no longer runs into the status. Before and after pictures are kept in `docs/work-log/images/phone-ticket-and-waiting/`.
