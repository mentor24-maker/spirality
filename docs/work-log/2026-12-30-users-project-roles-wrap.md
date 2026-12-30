## 2026-12-30 — Add Roles column to Users CRUD table (rework: wrap Project Roles)

Review found that the new Project Roles column could not wrap: its lines shared a style meant for one project per line, so a person who operates ten projects got one very long line that pushed the other columns off screen. The role lines now have their own style that wraps, and the Projects column keeps its no-wrap rule beside the Remove buttons. A test pins both.
