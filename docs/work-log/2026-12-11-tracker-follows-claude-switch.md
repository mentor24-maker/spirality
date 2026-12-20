## 2026-12-11 — Make the tracker's title and next-task suggestions follow the Claude account switch without a restart (#504)

The Add Task box's title suggestions and the next-task suggestions run Claude on the Mini. Until now they signed in with one stored token, read once when the tracker started, so switching Claude accounts meant restarting the tracker as well.

They now follow the same switch the lanes follow: the account named in `CLAUDE_ACCOUNT`, that account's own token, else the plain token, else the machine's own sign-in. The tracker looks again at most every three minutes, so a switch changed in Doppler reaches the suggestions within a few minutes. Its log names the account (never the token) and writes a new line only when the account or the reason for falling back changes. If Doppler cannot be read after a good read, the last good token stays in use and the log says so once.
