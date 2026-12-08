## 2026-12-08 — Read the lanes' Claude sign-in from Spirality's folder so StarCaster's lanes can use it (#475)

The lanes sign in to Claude with a long-lived token kept in Spirality's secret
store (Doppler). The runner asked for it while standing in the project's
folder, and Doppler chooses which sign-in to use by folder. StarCaster's folder
carries one that can only read StarCaster's secrets, so the request was refused
and its lanes fell back to the Mini's own login, which a restart locks. The
runner now steps into Spirality's folder for that one read and stays where it
was otherwise.
