## 2026-12-01 — Stop people other than the operator moving tickets to Queued or to Dane's statuses (#408)

The tracker already made sure that a ticket filed by anyone other than the
operator starts in Requested, so nothing reaches the build lane without going
through intake and Dane's "go". But once a ticket existed, anyone who could
edit it could also change its status: a teammate could push their own words
straight into Queued for the build lane, or put a ticket into Needs your
input or Ready to launch, which mails and texts Dane as if a loop had handed
it to him.

Now the tracker checks status changes made by people. Only the project's
operator or an admin can move a ticket, and nobody at all (not even Dane or
an admin) can put a ticket into Dane's two statuses by hand: those come only
from a loop's `ask`, so every "your turn" message is a real hand-over. Other
edits, like fixing a ticket's name or description, still work for everyone
who could make them before. A refused change saves nothing.
