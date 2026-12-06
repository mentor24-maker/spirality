## 2026-12-05 — Post on the bus when a project's worktree cleanup keeps failing (#430)

The daily worktree clean-up could fail on every pass for weeks and nobody
would know, because its failure was only a line in a log file. Now the
clean-up counts failed runs for each project. The second failed run in a row
posts one message on that project's bus naming the project, what failed and
which log to read. It says nothing more for six hours however long the failure
goes on, and one clean run starts the count over. A dry run or a project with
no bus posts nothing and says so in the relay log. A bus post that fails is
one line in the log and never changes the relay pass's result.
