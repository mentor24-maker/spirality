## 2026-11-28 — Make All Projects filter work on Tasks (#357)

The Tasks page's Board and List can show **All Projects** again. Three days
ago that choice froze the browser. It drew every ticket of every project,
about 175,000 pieces of page, and drew them again every minute, so it was
taken out.

Dane asked whether leaving out Live tickets would fix it, and it does. On
the real tracker, 1,677 of the 1,694 tickets are Live. With All Projects
picked, the page now gets only the tickets still in play, and Live is just a
number in its heading. Opened, Live says to pick a single project to see
them. Measured on a copy of the real tracker, the answer went down to
11.8 KB, and the page to 294 pieces on the Board and 1,459 on the List.
The limit set on the ticket was 20,000.

Each card names its project, and the List has a Project column. A task
filed from All Projects goes into the project picked in the Add Task box,
and that box won't file anything until one is picked. A single project's
Board and List are exactly as before, Live tickets included.

Review sent it back for two places that mixed up a remembered All Projects
with one project. The Console's Board and List tabs went to the first
project, so a click on one quietly forgot All Projects; they now open All
Projects. And Topics, Docs and API Usage, which show one project at a time,
showed the first project under a header still reading "All Projects"; the
header now names the project the page is showing, while Tasks still opens
All Projects.
