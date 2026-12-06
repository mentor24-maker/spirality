## 2026-12-06 — Phoebe can only act for Dane by using his own sign-in: give the tracker a delegate sign-in that acts for him, limited to the actions he allows and shown as Phoebe in the trail (#445)

The tracker can now hand Phoebe a sign-in of its own that acts *for* Dane
without ever knowing his password. It may only list and read tickets, file a
request, and comment; anything else is refused before the tracker reads or
writes a thing. Whatever it files always lands in Requested, so nothing
reaches the build lane without intake and Dane's own "go", and everything it
does is recorded under Phoebe's own id, so Dane's decisions and Phoebe's
actions never blur. Cancelling Phoebe's token changes nothing else.

Review fix: a delegate's comments now read back as written by a "delegate", not a loop, so Phoebe's token cannot forge the "PR opened:" or "REVIEW: PASSED" lines the merge relay trusts.
