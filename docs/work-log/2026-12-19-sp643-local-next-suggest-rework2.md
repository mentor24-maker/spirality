## 2026-12-19 — Every tracker suggestion (titles, next tasks, top developments) spends a Claude run: ask the local Qwen model on the MacBook first, and fall back to Claude when it can't answer (#565)

Second review round. The first fix refused a file that was itself a link, but
a project whose `docs` folder was a link to a folder outside the copy could
still get its `PLAN.md` read into the local model's prompt. The reader now
works out the real location of each file, folders included, and reads it only
when it is still inside the copy. A new test links `docs` to an outside folder
and checks the outside text never reaches the model.
