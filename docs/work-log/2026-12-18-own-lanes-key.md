## 2026-12-18 — Spirality's docs and installer still treat WaveCenter as a pipeline project, so SP-575 moved its lanes onto Spirality's code against WC-278: record it as separate and refuse to take its lanes over (#556)

Dane decided (WC-278) that WaveCenter stays separate from Spirality. This
change gives a project's settings file a new optional line, `ownLanes`, naming
the decision that says "this project runs its own lanes". When it is there,
Spirality's installer will not install, remove or rename that project's
background jobs (even if told to take them over), the release command will not
put it on a Spirality release, and the token script skips it. Each refusal says
which decision is behind it. Projects without the line behave as before.
WaveCenter's own file still needs the line, added through WaveCenter's queue.
