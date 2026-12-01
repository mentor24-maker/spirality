## 2026-11-30 — Merge only the pull request and commit that review passed (#382)

When Dane says "merge" on a ticket, the relay finds the pull request to merge
from a "PR opened:" line on the ticket, and checks that review passed from a
"REVIEW: PASSED" line. Until now it believed those lines whoever wrote them.
Anyone able to comment on a ticket could have added a line pointing the merge
at a different pull request, or written "REVIEW: PASSED" after review had sent
the work back.

Now only lines written by the loop's own sign-ins count. A line from a person,
or from an author the tracker could not identify, is ignored, and the merge is
refused with the usual note instead of merging something nobody reviewed. The
ticket page reads the same way, so it still shows the loop's pull request.

A copy of the real tracker showed no open ticket relies on a line a person
wrote: the 73 such lines are all on old tickets that are already Live.

Pinning the exact commit review looked at is the next slice (SP-470).
