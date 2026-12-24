## 2026-12-24 — Create the project's Vercel project in the onboarding wizard

The setup wizard can now set up a new project's hosting. A new question asks
whether it deploys on Vercel (the default is no), and with yes the wizard asks
which Vercel team to use and keeps the answer.

A new `hosting` step, after the database, looks at Dane's Vercel account. A
project already connected to the repository is left alone. Otherwise the step
checks that Vercel can see the repository, says what the project may cost, and
makes it: connected to the repository, with the settings it needs copied from
Doppler, in one call, so a refusal leaves nothing half made. It reads all three
back. The settings reach the live site only, not previews.

A project on a paid Vercel plan has no price of its own, but its usage can be
billed, so the wizard never calls it free. It stops until Dane approves a
monthly figure he wrote himself.

Two things stay Dane's, a browser login each: making the Vercel access token,
and letting Vercel see the repository. The wizard stops with the page for each.
No token or setting value is printed, logged or put in the state file.
