## 2026-12-17 — Give the weekly report a menu across the top to switch between its sections

A weekly report page now has a menu under its heading with two items, Top Five
Developments and Dev Progress Report. Only one section shows at a time, Top Five
Developments first, and the address remembers the pick (`#top-five` or
`#dev-progress`) so a reload or a shared link opens the same section. The heading
now reads "Weekly Report, <week>" because it names the whole report. An older report
that never had a Top Five says so in one line. The sections come from one list in
the page code, so adding a third is one new entry plus its drawing code.

Review follow-up: clicking a section in the menu no longer reloads the page or adds a Back step; it only switches the section and updates the address. A test now pins that.
