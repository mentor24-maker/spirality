## 2026-12-28 — On Settings, list SQL I need to run in Supabase

Dane suspected there was SQL he had been asked to run and had missed. Settings
now has a third tab, Database Setup, that lists every SQL file a loop's card
handed him, one box per project, newest first. Each row links the file at the
commit its card named, names the ticket and when it was last asked for, and has
a copy icon that puts the file's SQL on the clipboard (read from GitHub, private
repositories included; if it cannot be read, it says so and copies nothing).
Each project has an optional Supabase Address on its edit form, and Open Supabase
goes straight to that project's SQL editor.

The list is read from the cards already in the tracker, so nothing new is stored
for it. It does not say whether a file has been run, because nothing records
that yet: the next ticket adds the buttons that do. Each box also shows the
project's production check, or says there is none.

**Review fixes.** The list no longer shows the same file twice (a file named by full path in one card and by bare name in another is one row, also inside one card), keeps each card's file order, and shows the newest card that asked for a file with the link from the newest run block. A link typed with capitals in `GitHub.com` no longer breaks the tab or the card check. When a slow read leaves the browser refusing the copy, the page now says why and keeps the SQL it read, so a second click copies at once. Safari was not opened in this pass.
