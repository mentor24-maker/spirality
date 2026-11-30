## 2026-11-29 — Check edit permission on the seen mark and pipeline controls (#368)

The tracker gives each person a role, and most routes that change a project
already refused anyone whose role only lets them read (a viewer or a
reviewer). Two were left open with a note saying "not yet": marking a ticket
seen, and the pipeline controls (pausing lanes, wake times and the like).

Marking a ticket seen stays open to anyone who can see the ticket, now on
purpose and written down: it only records that you yourself have read it,
so it changes nothing about the project. The pipeline controls now check
both things: you must be the project's operator, and your role must let you
change the project. An operator whose role were set to viewer or reviewer is
refused and nothing is saved, and the Settings page stops offering them the
controls. That includes the release buttons (Name Release, Roll Back, Move
to Newest): review found the page hid them while the server still took the
change, so the server now refuses it too. Dane, as operator with an admin
role, sees no difference. The Roles notes now state this final rule instead
of "do not check it yet".
