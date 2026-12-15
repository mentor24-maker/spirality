## 2026-12-15 — The relay cannot act on Dane's answer when a ticket's pull request is in another repository: read the pull request where it was recorded

A ticket's pull request can live in a different repository from the project's own (Cassidy's work on Dane's vault). The relay used to refuse those on every pass, so Dane's "A" to merge sat unanswered for about 19 hours. Dane chose option A on the ticket: the relay now reads and merges the pull request in the repository where it was recorded.

In that other repository there is no CI, so the green-check rule is relaxed there only (red or running checks still stop a merge). The merge is pinned to the exact commit the review passed; the project's pre-merge step and "main moved" round are skipped, since they describe the project's own repository.
