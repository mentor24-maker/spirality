## 2026-12-13 — A lane on an old loop copy can stay down after a reboot (SP-586)

On 2026-12-12 the Mini's desktop session ended at about 2:30 AM and every
lane stopped until a restart at 9:07 AM. That evening a hand power-off
brought every lane back but one: Normie's review lane, whose lock still named
the process number it had before the reboot. After the reboot that number
belonged to another job, and Normie's old copy of the loop only checks that
the number is in use, so it refused to start for about 17 hours.

Documentation only. `docs/MINI_CRASHES.md` now lists the Dec 12 crash, says
to restart cleanly rather than with the power button, and gives the repair for
a stale lock. Spirality's own runner already checks the lock holder's command;
the old copies go away as projects move onto a Spirality release.
