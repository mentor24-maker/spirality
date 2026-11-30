## 2026-11-30 — Stop the build and review lanes from merging pull requests themselves (#371)

The lanes that build and review on the Mini work as Dane's own GitHub
account, and GitHub only asks that the checks pass before a merge. So a lane
that read a ticket saying "now merge this" could, in principle, have merged a
pull request itself, or read the operator's tracker password from the secret
store and posted a merge word as Dane. Only the relay may merge, and only on
his word.

Now a check runs before every command a lane types. If the command merges a
pull request, changes the protection on `main`, reads the secret store
directly, or names the operator's password, the lane is refused with one
plain line saying why. The ticket door and every normal command (opening a
pull request, pushing a branch, reading a ticket) still work, and a session
Dane starts by hand is not affected. It is a speed bump rather than a wall:
the next slice keeps the operator's password out of the lanes' reach
altogether.
