## 2026-12-27 — Related Tasks review fixes

Review found four misses in the new Related Tasks column, and all four are fixed.

- Typing words on a ticket's page now shows tasks related to those words. Before, the open ticket's own series filled all seven rows, so a duplicate of something else never appeared.
- A typed ticket number such as "like SP-721" now brings up that ticket and its series, even with no other words.
- An answer to words you have since changed is thrown away, so a slow search can no longer paint an old list while you type.
- Statuses read "Live", "Queued", "In review", the way the board writes them, and a row from another project names its project.

A failed read of the board when the box opens no longer writes its error over related tasks already on screen.
