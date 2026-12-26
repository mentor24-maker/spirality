## 2026-12-25 — Show results on Spirality's Tasks and ticket pages in the message strip

Review's fourth look found two faults in the "Could not refresh" line, and Dane
chose one more round to fix them.

- On a project's List and Lanes, the line blamed "the projects" when the list itself
  could not be read, and two failures looked like one. Each read now has its own
  plain name ("the list", "the projects", "the work in flight", "the stage
  colours"), so two failing together are both named.
- A refresh that failed late could write its line on whatever page you had
  moved to meanwhile, such as Settings, and leave it there. The line is now written
  only when the page you are on is still the one that refresh began on.
