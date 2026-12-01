## 2026-11-30 — Raise the door's GitHub output limit so stale-worktrees can list pull requests (#376)

The command that finds old, finished worktrees to clear off the Mini's disk
stopped working: it asks GitHub for every pull request ever opened, and that
list grew past 1 MB, the most the door would read. The answer got cut off
partway and the command gave up, saying GitHub's answer was "not a list",
just when the disk was 97% full and the cleanup was most needed.

The door now reads up to 64 MB from GitHub, plenty of room for years of
pull requests. If an answer is ever bigger than that, it says so in plain
words, naming the limit, instead of a puzzling "not a list". A trial run
(which removes nothing) now lists every worktree again: 537 are finished
and could be cleared.
