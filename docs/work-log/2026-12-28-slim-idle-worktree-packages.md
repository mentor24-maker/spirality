## 2026-12-28 — Clear installed packages from idle work folders when disk is low

When the Mini's free space drops below the disk manager's first level, the hourly worktree clean-up now does one more thing after it removes finished worktrees: it goes through the worktrees that stay, oldest idle first, and deletes their installed packages and build output (`node_modules` and the other folders the clean-up already treats as rebuildable). It never deletes a work folder, a file, a `.env` file or anything in `supabase/`, and it stops the moment free space is back above the limit.

A worktree counts as idle only when nothing in it changed for six hours, no program or container uses it, and its ticket is not being built. A pass that takes such a folder up again runs `npm ci` first; the build and review instructions now say so. The log and the relay line report "packages cleared", with how many worktrees and how much space came back, so the daily disk line can show it.
