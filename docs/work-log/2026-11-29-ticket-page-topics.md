## 2026-11-29 — Show and change a ticket's topics on its own ticket page (#360)

Topics (the key areas of a project, such as "Payments") could only be seen
and changed on the Tasks page's List view. A ticket's own page did not show
them at all. Now the **Change This Ticket** panel has a **Topics** row: the
ticket's topics as small chips, each with a × to take it off, and an **Add a
Topic** dropdown offering the project's other topics. A change saves the same
careful way every other field on that panel does (it is refused, rather than
overwriting, if a loop moved the ticket meanwhile), and the green message
strip at the top says "Topics: Saved." A topic changed here shows the same on
the Tasks page.
