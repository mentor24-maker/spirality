## 2026-12-28 — Fit Projects, Topics, Users and Settings to phones

On a phone, the Projects, Topics, Users and Settings pages now fit the screen. A table scrolls inside its own box, with the name pinned at the left and each row's buttons within reach. A project's Overview stacks its Key Metrics so none run off the edge.

After review, four faults were fixed. The pinned name no longer applies to the Docs and AI Account tables, where a long file name covered the Download and Remove buttons. The row icon links (Project Overview, View Project, Edit Project) and the Settings tabs are now 44 pixels tall, so a thumb can hit them. Before and after pictures at phone and desktop width are in `docs/work-log/images/phone-manage-pages/`. Desktop is unchanged.

A second review found two more on Settings, Database Setup. The "Open Supabase" link was 24 pixels tall; every small button on a phone is now 44. The file's name scrolled out of view beside its buttons, so it is now pinned at the left, and the row's buttons wrap in a narrower cell so none ends up hidden under it. The Add Topic and Add Tag bars on Topics are 44 tall too. Checked in a real browser at 390 and 360 pixels wide: the page is no wider than the window, and every button sits clear of the pinned name.
