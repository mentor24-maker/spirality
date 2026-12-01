## 2026-12-01 — Give the flaky tests realistic time budgets (#389)

Two of the automatic checks sometimes failed when the Mac Mini was busy running
several loops at once, even though nothing was wrong with the work being
checked. One gave a stand-in program less than half a second to start and
answer; on a busy machine starting a program can take longer than that. The
other gave a pretend "restart a background job" step only 3 seconds when it
needed about 2. Each time, a review had to work out that the failure was not
the pull request's fault, and sometimes good work was sent back.

Now those checks get several seconds, and only the cases meant to time out keep
a short limit. A check that freezes completely is also stopped after 10 minutes
(the slowest test file takes about 2.5 minutes on a busy Mini), and the GitHub
check stops after 30 minutes instead of running for hours. One detail learned
on the way: Node's time limit covers a whole test file, so a frozen test is
reported by its file's name.
