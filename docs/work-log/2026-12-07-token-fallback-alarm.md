## 2026-12-07 — Say so when a lane falls back to the Mini's own Claude sign-in (#463)

Each lane is meant to sign in to Claude with a long-lived token kept in Doppler
(the secret store). When it could not, it quietly used the Mini's own login,
which stays locked after a restart until someone signs in at the screen, so a
restart could stop every such lane at once. The only trace was a line in a log.

Now the project's bus gets one alarm a day naming the lane, the reason and the
fix. When Doppler itself fails, the log keeps Doppler's reason instead of only
"exited 1", so StarCaster's unexplained failure will name its cause if it
happens again.
