## 2026-12-23 — Show the Suggest checkbox on Add Task for All Projects

The Suggest checkbox on the Add Task bar used to vanish whenever a page covered
every project, which made it look lost: on Waiting on You always, and on Board,
List, Lanes and the Console with All Projects picked. It now shows on all of
them. With All Projects, the box has one Project picker at the top, used by the
Add Task form and by Suggest Next Tasks alike. Until a project is picked there
is nothing to run; picking one shows that project's own suggestions and
settings. Filing from there keeps you on the page you were on and never changes
its project filter. The pick survives the page redrawing itself, but a reload,
or filing a task from the form, asks for the project again, so a task never
goes to the last project by accident.

This is part of the Add Task overhaul with SP-719, SP-721 and SP-722, which
build on it: the one picker is the one SP-721's list follows, and SP-722 moves
the checkbox into the open pane on every page.
