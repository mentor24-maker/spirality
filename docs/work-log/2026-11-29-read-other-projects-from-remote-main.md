## 2026-11-29 — Write down that another project is read from its remote main, and which projects still carry a loop copy (SP-430)

On 2026-11-28 the session that renamed a ticket's Kind to Type (SP-426)
checked StarCaster's code in the MacBook's StarCaster folder, which had not
been pulled for three days. It still showed StarCaster's own copy of the
loop, so the session built a stopgap to keep that copy working. But StarCaster
had already deleted the copy on 2026-11-26, and the stopgap came back out the
same afternoon (SP-427).

The rule that came out of it is DOCTRINE 6.26: before deciding anything from
another project's code, fetch it and read its `main` on GitHub, never the
folder on this machine. The onboarding guide's list of projects that still
carry a copy of the loop was wrong the same way. Checked on GitHub, it is now
WaveCenter, Normie and PressPlay, not StarCaster. `CLAUDE.md` no longer says
StarCaster runs its own copy.
