## 2026-12-19 — Ask the local model for next-task suggestions first, review fixes (#565)

Review found that the local model's prompt could pick up a file from outside
the project's copy if CLAUDE.md or docs/PLAN.md was a symlink. Those files are
now read only when they are plain files, and a test proves the outside text
never reaches the model. The local attempt also now stops waiting when the
whole run's time limit would, the prompt tells the model it has no tools, and
the file-path listing stops walking the project once it is full.
