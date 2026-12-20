## 2026-12-11 — Which Claude account the lanes bill (SP-574)

On December 10 Dane switched the Mini and the MacBook from one of his Claude
accounts to the other. The account he switched to was already at 65 percent
of its week. The reason: since the night of December 6 most lane passes have
not used the Mini's own Claude sign-in at all. They sign in with the
long-lived token in Doppler, and that token bills whichever account the
Mini's browser was signed in to at claude.ai when `claude setup-token` ran.
Switching the Mini's sign-in moves only the passes that fall back to it.

This writes that down in LOOP_ENGINEERING.md, with how to move the loops to
another account, and points to it from the rebuild steps. The thread's
prompts are logged too.

No code changed.
