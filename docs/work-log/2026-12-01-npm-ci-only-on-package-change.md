## 2026-12-01 — Run npm ci only when the package files changed (#391)

Before every pass, each lane brings the project's folder up to date with the
newest merged work. Until now it also threw away and reinstalled every
software package the project uses, every single pass, even when nothing about
those packages had changed. For a large project that takes minutes, and it
happens while the lane holds the one lock all the lanes share, so the relay
would give up waiting and run old code, and the project's own running server
had its packages pulled out from under it.

Now a lane reinstalls only when the newest work actually changed the list of
packages (`package.json` or `package-lock.json`), or when the packages folder
is missing. That is the rule the relay already followed. When it does
reinstall, the lane's log says so in one line starting
`reinstalling packages:`, with the reason.
