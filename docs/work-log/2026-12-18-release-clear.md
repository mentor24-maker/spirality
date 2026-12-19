## 2026-12-18 — Take WaveCenter off Spirality's release list once its lanes run its own code again (#559)

Spirality keeps a list saying which release of its code each project runs. Once WaveCenter's lanes moved back onto WaveCenter's own code, it should not be on that list, but there was no way to take a project off it, only to name a new release.

This adds `release clear --project <slug>`. It removes the release named for a project so the list shows "none named", checks that the change really stuck, and refuses to touch Spirality's own project. WaveCenter already showed "none named" when this was built, so the command was proven on a scratch project in a test.

Clearing forgets the project's earlier release names too, so there is no roll-back history afterwards.
