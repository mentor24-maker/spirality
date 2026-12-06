## 2026-12-06 — Phoebe can only act for Dane by using his own sign-in: give the tracker a delegate sign-in that acts for him, limited to the actions he allows and shown as Phoebe in the trail (#445)

The tracker can now hand Phoebe a sign-in of its own that acts *for* Dane
without ever knowing his password. It may only list and read tickets, file a
request, and comment; anything else is refused before the tracker reads or
writes a thing. Whatever it files always lands in Requested, so nothing
reaches the build lane without intake and Dane's own "go", and everything it
does is recorded under Phoebe's own id, so Dane's decisions and Phoebe's
actions never blur. Cancelling Phoebe's token changes nothing else.

Review fix: a delegate's comments now read back as written by a "delegate", not a loop, so Phoebe's token cannot forge the "PR opened:" or "REVIEW: PASSED" lines the merge relay trusts.

### Round 3: the door now reads a delegate as a delegate (#445)

The relay does not read the page's thread; it asks the tracker who wrote each comment, and that answer still called Phoebe's sign-in a "machine", so a forged "PR opened:" or "REVIEW: PASSED" line from Phoebe's token would have been believed. The answer now says "delegate", the door passes that word through, and the reports and search no longer count a delegate's comments as the loop's. A new test posts both forged lines with a delegate token and reads them back through the real door.
