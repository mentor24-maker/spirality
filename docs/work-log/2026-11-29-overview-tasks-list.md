## 2026-11-29 — Show the project's Tasks list under its overview (#366)

A project's Overview page now shows the project's tickets underneath its
overview and Key Metrics, under a "Tasks" heading with links to the project's
Board and List. It is the very same list the Tasks page draws, not a copy:
the Tasks page's drawing code learned to draw just its list into another
page. So sorting, the priority and assignee dropdowns, tags, topics and
delete all work there exactly as on the Tasks page, and a change made from
the Overview is saved and read back the same way, then the Overview is drawn
again where you were on it.

Looking at a project's Overview does not change which project or view the
Tasks page remembers, and the Tasks page looks exactly as it did before.
