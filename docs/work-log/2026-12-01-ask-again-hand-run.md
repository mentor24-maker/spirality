## 2026-12-01 — A loop asks Dane again a question he already answered when the next step is a hand-run session's, not his (#401)

On CAS-28, Dane picked option A on a card. The next loop pass found that
doing A needed work its lane is not allowed to do (cutting a Spirality
release from another project's lane), and instead of saying so, it sent him
a new card with the same choice in different words. He could not tell what
was being asked.

The build loop's written rules now say: before asking Dane anything, look
for an answer he has already given. If he has, and the next step belongs to
a hand-run session or another project, leave him a plain note ("You chose A.
That needs a hand-run session to do this; nothing for you to decide"), file
that step as a ticket where it belongs, and do not ask again. If something
truly new is still needed from him, the card starts by naming the answer it
builds on and asks only the new thing. The loop contract carries the same
rule, and a test fails if the rule is ever removed.
