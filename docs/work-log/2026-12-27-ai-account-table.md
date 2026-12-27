## 2026-12-27 — Manage AI accounts from a table on the Settings page

Settings > Pipeline Controls now opens with **AI Account** in place of Claude
Account. It says which account the loops run on, as Model | Account, then lists
every stored account in a table: its status, how much of the five-hour and
weekly limits is used and when each resets, the loops' tokens this week, and
when its sign-in expires. Select an account and press **Switch to:** to move
the loops.

Adding an account no longer needs the Mini. Press Add Account, open the link it
gives, approve, and paste back the code Claude shows. The tracker runs
`claude setup-token` itself and puts the sign-in straight into Doppler; the page
never sees it. Renewing, editing, cloning and deleting are there too. The
account the loops use cannot be deleted, and an account stored twice under two
names is pointed out, because the usual cause is a browser signed in to the
wrong account.

A computer's own sign-in, for sessions started by hand, is still changed on
that computer; the page gives the command.
