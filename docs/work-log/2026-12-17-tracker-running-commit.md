## 2026-12-17 — Make the tracker say which commit it is running (#540)

The tracker now answers one new question: which version of the code did you start on? Asking `GET /running` returns the commit and the time the server started. Until now the only way to tell whether a merge had reached the running tracker was to compare page files by hand, as was done for SP-614. A later step can use this answer to hold a ticket back from Live until the tracker runs the merge. Nothing else changed; if git cannot be read the answer says null rather than guessing.
