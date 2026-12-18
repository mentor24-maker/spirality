## 2026-12-17 — Make the tracker say which commit it is running (#540)

Review sent this back for a timing gap: the tracker noted which commit it was
running about a second after its code loaded, after it had asked Doppler for
keys. A pull landing in that second would have made the tracker name code it
never loaded, which is the false "it's running" answer the next ticket relies
on not getting. The commit is now read as the very first thing the server does
when it starts. Git is also given a few seconds at most, so a stalled git can
never keep the tracker from listening. The new test makes its scratch
repository the way the other tests do, so a commit hook can never send it to
the real repository. The docs now say the commit names the server code, not
necessarily the page files, which are read from disk on every request.
