## 2026-11-30 — A project's server on the Mini keeps running old code after a merge: pull its copy and restart it, as the tracker already does (#369)

Some projects run their own small web server on the Mini; Cassidy's serves its
page on port 4190. When a Cassidy change merged, the Mini's copy of the files
could be brought up to date, but the server that was already running carried
on with the old code. That is why Dane saw no new tabs on a ticket marked
Live: someone had to restart the server by hand.

Spirality already restarts its own tracker after each update. Now a project
can name its server in its settings file (which program it is, the port it
answers on, and which folders and files matter to it), and after each update
the loop restarts it when one of those changed, then checks it answers again.
The log says either "server restarted" or, loudly, that it did not and the
exact command to run by hand. The same code does both jobs, the tracker's and
the project's, so a fix to one is a fix to both. A project that names no
server sees no change at all; Cassidy's settings get the one new line through
Cassidy's own queue.
