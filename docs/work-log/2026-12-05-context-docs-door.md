## 2026-12-05 — The loops never read a project's Context Documents: let the door fetch them and have intake, build and review read them first (#428)

A project can keep files on the tracker's Docs page (briefs, notes, reference
material), but nothing that builds or reviews the project ever looked at
them. There is now a command, `context-docs`, that lists those files or saves
them to a folder, checking each against its listed size. The three lanes
(intake, build, review) are told to save and read them before they start, and
to report any file that did not save rather than carry on without it. On
ClickUp, which keeps no such files, the command says so instead of claiming
there are none.

Rework (review round 1):

Review found that all three lanes saved a project's documents into the same
fixed folder. Running twice piled up duplicate copies, a document Dane had
removed stayed behind, and two lanes saving at once could trip over each
other and fail their pass. Now each pass makes its own fresh folder and reads
only the files the command says it saved. The review also asked for a clearer
note that a tracker with no documents (ClickUp) is reported and the lane
carries on, for `--to` with no folder to be an error instead of a quiet
list, for the command to appear in the skills' command lists, and for an
unnamed document to be saved as `context-doc` rather than `attachment`.

**Second review round.** Each of the three lanes now saves the project's
documents into its own folder (`/tmp/<project>-context-build`, `-intake`,
`-review`) and empties it at the start of every pass, so copies no longer pile
up on the Mini's disk and two lanes never share a folder. The command lists in
the build and intake skills now show the whole command, with the folder set in
the same line. A new test runs the real command against a ClickUp project and
checks it exits 1 with a plain sentence and never says "(none)".
