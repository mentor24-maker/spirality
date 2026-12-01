## 2026-11-30 — Make sign-in refuse floods without freezing the tracker (#381)

Checking a password is slow on purpose, so that guessing passwords is slow
too. But the tracker did that slow check in a way that stopped everything
else while it ran: every page, every lane and every other request waited. And
the lockout only counted wrong passwords per email, so someone on the
internet trying a different email each time was never stopped, and could
keep the whole tracker busy.

Now the password check runs in the background, so the tracker keeps
answering everyone else while it checks. No more than four checks run at once
at each way in (the public address, or the Mini's own network); a fifth is
told straight away to wait a moment. And thirty failed sign-ins at one way in,
whatever the emails, close that way in for fifteen minutes. The two ways in
are counted apart, so a flood from the internet never stops Dane signing in
on the Mini's own page.

Review found a gap in the first version: because checks now run side by
side, several guesses sent at the same moment all got past the lock before
any of them was counted, so a right password could sign in after seven wrong
ones. Now a guess still being checked counts as a failure until it is
answered, so the fifth wrong guess for an email blocks every other try for it
at once, exactly as before. And if a password is reset while the old one is
being checked, the old one no longer gets in that one last time.
