## 2026-12-28 — Fit Projects, Topics, Users and Settings to phones

On a phone, the management pages now fit the screen. Checked in a real browser at 390 and 360 pixels wide: Projects, a project's Overview, Details, Edit and New Project, the setup pages (with a made-up setup), Topics, Users and Settings.

What was wrong: the Users page was 535 pixels wide on a phone, so the whole page scrolled sideways. The cause was a few invisible words in the Roles table that escaped the table's scrolling box. They are now clipped with it. The tables keep each row's Name in view at the left edge while the rest, and the row's buttons, scroll inside the table's own box. A project's Key Metrics now show each label above its value, so long values are readable instead of squeezed into a thin column.

Every rule is in `tracker/web/phone.css`, inside the phone-width rule, so a wide screen draws exactly what it did before.
