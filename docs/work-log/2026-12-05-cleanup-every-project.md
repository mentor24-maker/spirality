## 2026-12-05 — The worktree cleanup fails for StarCaster, PressPlay, Upwork Blaster and Normie and tells no one: make it work for every project and say when it fails (#429)

Every build and review pass leaves a work folder behind, and a daily clean-up is supposed to clear the finished ones so the Mini's disk does not fill again. It only ever worked for WaveCenter. StarCaster's run reached an older copy of the tool that did not know the clean-up command, and Upwork Blaster, PressPlay and Normie were refused because their settings files pre-date a version line that was added later.

Now the clean-up always uses Spirality's own tool, acting for the project, so an older copy never gets in the way. A narrow opt-in, set only by the clean-up, lets it read those older settings files; every other command still refuses them. A dry run against all four projects counted what it would remove. Telling someone when the clean-up keeps failing is the next ticket.
