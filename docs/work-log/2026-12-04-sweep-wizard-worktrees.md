## 2026-12-04 — The worktree cleanup only runs for projects whose relay runs from Spirality: clean every project's worktrees on the Mini (#421)

Every build and review pass leaves a finished working folder behind, and on 12/1 those folders helped fill the Mini's disk. The daily cleanup that removes them only ran for projects whose relay is Spirality's own script. WaveCenter, Upwork Blaster, PressPlay and Normie still run their own older copy, so they kept every folder (WaveCenter had 100).

Now Spirality's own relay, once a day, looks at the relay jobs on the Mini, finds the ones that are not running Spirality's script, and runs the same cleanup for each of those projects. Each project has its own once-a-day timer and its own log, and one project failing never stops the next or changes the relay's verdict. What is removed is decided exactly as before: nothing forced, nothing with edits, unpushed or still in use.

I tried it as a dry run against WaveCenter on the Mini: it would remove 96 of 97 and remove nothing now.
