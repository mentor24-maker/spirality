## 2026-12-24 — Create the project's Supabase database in the onboarding wizard

The setup wizard can now make a new project's Supabase database for it. A new
question asks whether the project needs one (the default is no). With yes, the
wizard asks which Supabase organization and region to use and how many running
projects the free plan allows a person, and keeps the answers.

A new `database` step then looks at Dane's Supabase account. If a project of
that name is already there it leaves it alone. If a free slot is open it says
"no charge"; if the organization is on a paid plan or the free slots are used
up, it stops and asks for his word on the amount first, and with no price
written it stops for good, because it never treats an unknown cost as free.
On his one y it makes the project, waits until Supabase says it is ready, then
saves the project's address and keys in the project's own Doppler config and
reads each one back. No key, password or token is ever printed, logged or put
in the state file. Making the Supabase access token stays Dane's step: if it
is missing the wizard stops and names the page to open and the Doppler name to
save it under. A refused or half-made project says what happened, and the
rerun finds the one that was made instead of making a second.

The step stores Supabase's new publishable and secret keys (the old anon and
service_role keys are being retired, so they are only a fallback), and it
stores the database password the moment the project exists, so a slow start or
a failed key read cannot lose it. A project that is paused says so, and a plan
the step cannot read is treated as an unknown cost, never as free.

The checklist has a new section 7 for the database.

A price of 0 written for a paid project is refused and never counts as free. An error text from Supabase is cleaned of secrets before it is cut, so no part of a password can leak. A project whose address in Doppler differs is stored again; one that failed to start stops at once; a removed one is not counted as there; and a Doppler failure other than "not found" is no longer reported as a missing token.
