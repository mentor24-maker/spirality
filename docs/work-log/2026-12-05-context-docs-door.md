## 2026-12-05 — The loops never read a project's Context Documents: let the door fetch them and have intake, build and review read them first (#428)

A project can keep files on the tracker's Docs page (briefs, notes, reference
material), but nothing that builds or reviews the project ever looked at
them. There is now a command, `context-docs`, that lists those files or saves
them to a folder, checking each against its listed size. The three lanes
(intake, build, review) are told to save and read them before they start, and
to report any file that did not save rather than carry on without it. On
ClickUp, which keeps no such files, the command says so instead of claiming
there are none.
