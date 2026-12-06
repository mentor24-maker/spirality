## 2026-12-06 — Rework for the lane-name field (#434)

Review found three places that still named lane files by the tracker slug. The timed-out-pass note now points at the lane-named log, the tracker page reads each lane's log and relay tick file by the lane name (it still uses the slug for the tracker project itself), and the installer refuses a project when either of its names matches either of Spirality's. The manifest doc now says to write `laneName` only for projects whose lanes run from Spirality.
