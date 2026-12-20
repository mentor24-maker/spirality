## 2026-12-07 — A change that adds a database file never tells Dane to run it: put the SQL on the ticket's Ready to launch card (#459)

Dane found seven database files waiting only when the weekly report listed
them. Now, when a pull request adds or changes one, the card that hands him the
work must say "Run this before you test", with a link to each file and a line on
what it is for. A card that leaves one out is refused, so it cannot be
forgotten. Work with no database file looks as it did before.
