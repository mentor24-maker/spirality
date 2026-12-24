## 2026-12-23 — Stop the onboarding wizard for Dane before any charge

The setup wizard now has a place where a step can say what it would cost before
it does anything. If the step is free, the wizard says "no charge" and goes on.
If it would charge money, the wizard shows the amount, how often, and who
charges, then stops and asks Dane for a yes. A cost the wizard cannot work out
stops it too, and is never counted as free. Dane's yes is remembered for that
exact amount, so a rerun does not ask twice, but if the amount changes it asks
again. No step charges yet; this is the guard that the Supabase, Vercel and
domain steps will be built on, so none of them can spend money unseen.

Review round 2: the setup wizard now checks the cost for a step every time it runs, even one it finished last time, because a finished step such as making the repository can do its work again if the repository has gone. Before, such a rerun could have charged with no question asked. A step's cost check now says "already there" (free) when the thing exists. A damaged file of Dane's earlier yeses now stops the run with a message instead of being overwritten.
