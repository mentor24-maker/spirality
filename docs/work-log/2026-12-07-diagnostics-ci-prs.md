## 2026-12-07 — Show main's build and stuck pull requests in the Reporting page's Diagnostics section (#466)

The Reporting page now says, for each project, whether the latest check on its
main code passed, and whether approved work is sitting unmerged. Both are asked
of GitHub, at most once a minute. When GitHub cannot be read the line says
Cannot Tell, never Green. This is the gap that let StarCaster's auto-merge stay
stopped behind a failed build with nothing in front of Dane.

It also fixes a fault found on the way: the server was dropping the list of
other projects, so the page showed only Spirality's lanes.
