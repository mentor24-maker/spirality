## 2026-12-19 — Every tracker suggestion (titles, next tasks, top developments) spends a Claude run: ask the local Qwen model on the MacBook first, and fall back to Claude when it can't answer (#565)

Next-task suggestions now try the MacBook's local model before Claude. The
tracker still copies the project's `main`, but a bare prompt to the local
model cannot open files, so the project's `CLAUDE.md`, `docs/PLAN.md` and its
list of file paths are read from the copy and put into the prompt, each cut
to a size and the whole prompt held under one cap. If the MacBook is away,
slow, answers something unreadable, or the tickets are too large to fit, the
same Claude run as before happens. Every run writes one log line saying who
answered. With no local model address set, nothing changes.
