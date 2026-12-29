## 2026-12-29: Reporting stuck on Loading

1. > The reporting page keeps getting stuck on Loading. Please fixe.

   Led to: [SP-863](http://mac-mini.local:4180/t/SP-863), "Stop Reporting page getting stuck on Loading", and the change that ships with this file: a time limit on every page read, a page that recovers when one of its files does not load, and a report that takes about half the time.

2. > check if SP-863 passed review

   Led to: the finding that a second review had sent it back, and the fix for what it found, in the same pull request.
