## 2026-12-24 — Warn before onboarding when Doppler has no free project

A real setup (Spiral Pictures) passed the wizard's look and then stopped
halfway, because the Doppler workplace had no room for one more project, and
by then the GitHub repository had already been made. The look now counts the
Doppler projects against the workplace's limit before anything is made. If the
new project would not fit, its row is BLOCKED and says the two ways out:
remove an unused Doppler project, or raise the limit (a billing screen, Dane's
call). A project that already exists needs no new place, so it still shows as
ready. The limit is a plain setting, `DOPPLER_PROJECT_LIMIT`, kept in Doppler
and not in this public repository; when it is not set, the look says it could
not tell and blocks nothing.
