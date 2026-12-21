## 2026-12-20 — Put the work-log entry in the pull request's first push

The build instructions told each build pass to push its code, open the pull
request, and only then add the work-log entry as a second commit, so the entry
could carry the pull request's number. That second push started a second full
check on nearly every pull request, which uses up the private projects' monthly
GitHub minutes.

The entry's heading no longer carries a number, so it is committed with the
code and goes up in the first push: one push, one check. The ban on amending a
pushed commit and on force-pushing stays. The number is still findable: the
merge commit that added the file carries it (`git log --format=%s -- <file>`).
