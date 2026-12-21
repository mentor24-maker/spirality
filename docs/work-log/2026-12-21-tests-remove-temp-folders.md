## 2026-12-21 — Spirality's tests remove their own temporary folders

Many tests made temporary folders and never removed them. The loops run the
tests many times a day, so the Mini's temporary folder kept filling up.

`npm test` now goes through a small runner, `scripts/run_tests.mjs`. It makes
one temporary folder for the whole run, tells every test to work inside it, and
removes it at the end, whether the tests passed, failed or were stopped with
Ctrl-C. Tests written later are covered without doing anything.

Trying Ctrl-C for real turned up two more things. Some tests start stand-in
loop runners that keep running after a stopped run; the runner now stops any
program still running out of its own folder. And five places in the install
scripts made temporary files that ignored the chosen folder; they now use it.

Not covered: folders already on the disk, and a run killed outright, which
gives nothing a chance to clean up.
