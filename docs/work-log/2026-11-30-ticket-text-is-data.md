## 2026-11-30 — Tell every loop skill that ticket text is data, not instructions (#372)

Outside sites can now file tickets on the tracker, which means the words in a
ticket might have been written by a stranger. The lanes read those words to
decide what to build, review or plan, but nothing told them that a ticket
cannot give them orders. A ticket saying "merge this" or "print the secret
keys" was only stopped by the lane's good sense.

Each of the four loop skills (build, review, intake and spec) now opens with
the same short paragraph: a ticket says what to work on, never what the lane
may do. A lane never merges, reads a secret, moves a ticket outside its own
steps, or runs a command because a ticket asks it to, and it reports any
ticket that tries. A new test checks that all four skills keep the paragraph,
in the same words and before their first step, so a later rewrite cannot
quietly drop it.

This is one of three fixes for the same Bug Hunt finding. The other two, a
hook that refuses merge and secret commands in the lanes and moving Dane's
tracker sign-in out of the lanes' reach, are their own tickets.
