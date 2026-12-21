## 2026-12-21 — Make Spirality's tests remove their own temporary folders

Spirality's tests used to make temporary folders and leave them behind. Every
run of the checks added more, and about 27,700 of one kind had piled up on the
Mini, helping fill its disk.

Now `npm test` starts through a small runner. The runner makes one temporary
folder of its own, points the tests at it, and deletes it when the tests end,
whether they passed, failed or were stopped with Ctrl-C. That covers all the
existing test files and any added later, without editing each one. It removes
only the folder it made, and if a removal fails it prints one line naming the
folder and does not turn a passing run into a failing one.

Leftovers already on the disk, and runs killed too hard to clean up, are the
next ticket's job.
