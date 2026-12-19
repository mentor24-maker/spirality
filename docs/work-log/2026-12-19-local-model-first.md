## 2026-12-19 — Ask the MacBook's local Qwen model for title suggestions and top developments first, and fall back to Claude (#562)

The Add Task box's five title suggestions and each week's Top Five
Developments now go first to a small AI model running on Dane's MacBook,
instead of always spending a Claude run. If the MacBook is asleep, too slow,
unreachable, or gives an answer the tracker cannot use, the tracker quietly
runs Claude exactly as before, so nothing waits on the MacBook for more than
a few seconds. Nothing changes until an address is set for the MacBook. Every
run logs who answered, so the Claude runs saved can be counted. A new guide,
`docs/LOCAL_MODEL.md`, has the steps Dane runs on the MacBook (reach it over
Tailscale only, since the model has no password).
