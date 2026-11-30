## 2026-11-29 — Check edit permission on context documents, usage rows and ticket copies (#359)

A person whose role only lets them read (a reviewer or a viewer) could
still upload or remove a project's context documents, add, change or remove
its API usage rows, and copy a ticket into it. Every other write already
refused them; these six had been missed. They now make the same check, so a
reviewer or viewer gets the same "you cannot change this" answer and
nothing is saved. Copying a ticket is checked against the project the copy
would go into. Reading documents and usage rows is open as before. A new
test tries each of the six writes as each kind of person and confirms
nothing changes when it is refused, and the roles notes now list only the
seen mark and pipeline controls as not checking yet.
