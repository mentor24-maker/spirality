## 2026-12-18 — Record in Spirality's docs that WaveCenter is a separate product, outside the move onto Spirality's code (#553)

Spirality's docs still listed WaveCenter among the projects the pipeline
builds and planned to move it onto Spirality's code. Dane had already decided
otherwise on WC-278 (2026-11-28): "WaveCenter and Spirality stay clearly
separate: Spirality is Alphire's product, WaveCenter is the DEO. WaveCenter
gets its own door, written for WaveCenter and talking to the tracker only
through its API, not a copy of Spirality's code." SP-575 moved WaveCenter's
lanes onto release-4 against that decision.

The docs now say so: `docs/INTEGRATION.md` has a "WaveCenter is separate"
section and no longer lists it as a pipeline project; `docs/ONBOARDING_A_PROJECT.md`
and `docs/LOOP_CONTRACT.md` drop it from the lists of projects whose lanes
or copied loop Spirality replaces; the WaveCenter onboarding page carries a
note that it later left the pipeline. SP-575 has a comment pointing at WC-278.
Nothing in code changed; the installer refusal is the next slice (SP-636).

Review round 2: the review found three more places that still planned WaveCenter's move. `docs/PLAN.md` now opens with a dated note that its WaveCenter half was overtaken by WC-278, `docs/REBUILD_ON_A_NEW_MAC.md` no longer lists WaveCenter as a project whose copy will be removed, and `docs/LOOP_CONTRACT.md` no longer says WaveCenter will run Spirality's relay "yet".
