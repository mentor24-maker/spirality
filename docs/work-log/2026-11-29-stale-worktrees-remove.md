## 2026-11-29 — Add a --remove option to stale-worktrees that clears STALE worktrees (#361)

Every time a loop pass builds or reviews a ticket, it makes its own working
copy of the code (a "worktree") in `.claude/worktrees/`, and nothing ever
cleaned them up. There are 528 now. Last week's tool, `stale-worktrees`, could
already say which ones are finished, but it only listed them.

Now `npm run clickup -- stale-worktrees --remove` clears the finished ones,
and adding `--dry-run` shows exactly what it would clear without touching
anything. It is careful in the ways that matter. It only removes a copy that
is finished and holds no unsaved edits. It never forces git past a refusal.
It never removes the copy it is running from. It deletes a copy's branch only
when that branch's pull request is merged or closed, and only on this
machine, never on GitHub. Anything still in use, never pushed, or that it
could not read stays put, and the output names it as kept. If git refuses
one, the output says `FAILED`, the rest still go, and the command reports
failure at the end instead of a success line.

Today's dry run in the lanes' checkout lists 521 copies that would go and 7
that would stay. It is run by hand; no lane runs it on its own.

Review caught one real danger before it shipped: a build pass's brand-new
copy looks finished for its first few minutes (nothing in it yet but what is
already on `main`), so `--remove` run at the wrong moment would have pulled
it out from under the pass. Now a copy with no pull request goes only when it
is a review pass's `-review` copy; any other one is kept and the line says it
may be a build that has not started writing. A branch is also kept when it
holds a commit that is in neither its pull request nor `main`, so a reused
branch name never loses work. The dry run now lists 522 copies to go and 8 to
stay; 31 of the 522 keep their branch under that second rule.
