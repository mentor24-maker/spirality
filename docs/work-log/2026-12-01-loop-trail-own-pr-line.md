## 2026-12-01 — Read only the loop's own PR opened line when finding a ticket's pull request (#395)

The loop finds a ticket's pull request by reading its "PR opened:" comment.
There were two copies of that reader. The careful one, used when merging,
only believes a line the loop itself wrote. The other, used by the ticket
commands and the relay's "merged elsewhere" check, believed anyone's comment,
even a sentence quoting a different ticket's pull request. That could have
moved a ticket to Live because some other pull request had merged, and
dropped its real one off Dane's list.

Now there is one rule: both places use the careful reader. The review checks
(has this passed review? how many times was it sent back?) likewise count
only verdicts the review loop wrote, so a person typing "REVIEW: PASSED"
is not a review. Nothing the loop writes has changed.
