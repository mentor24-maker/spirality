## 2026-12-21 — Finished work folders go within hours, and nothing unsaved goes with them

Every build and review pass makes its own copy of the project (a "worktree")
to work in. A clean-up already removed finished ones, but only once a day, so
folders piled up until the Mini's disk ran low.

It now runs every hour. Before it removes the folder of a merged pull request
it checks that nothing would be lost: no unsaved or new file, no commit that
GitHub does not have, no lock, no program still using the folder, and no
ignored file other than the rebuildable ones. Anything it keeps is named in
the log with the file or program that held it, and the closing line says how
much space came back. A check it cannot take keeps the folder.

A project lists its own rebuildable files in its settings file. Until it
does, its ignored files are removed as before, and the log names them.
Projects that run their own lanes, such as WaveCenter, are left alone.
