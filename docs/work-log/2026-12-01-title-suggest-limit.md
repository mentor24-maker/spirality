## 2026-12-01 — Limit how many title suggestions run at once (#406)

The Add Task box can suggest five titles for a new task. Each time someone
asks, the tracker starts a Claude run on the Mini, and until now nothing
limited how many could run together. A burst of requests could start a
crowd of them, using up the Claude quota the build and review lanes depend
on, and the Mini's memory with it.

Now each person can have one title run going at a time, and the whole
tracker at most three. Anyone past either limit is told plainly to try again
in a moment (or write their own title), and nothing extra starts. A run gives
its place back however it ends, even when it fails or times out, so nobody
is left locked out. People who can only look at a project (viewers and
reviewers) can no longer start a run at all, the same as they cannot add a
ticket.
