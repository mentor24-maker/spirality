## 2026-12-29 — Stop Reporting page getting stuck on Loading

Two failures left "Loading…" on the page for good, both reproduced in a browser: a read that stalled, since no read had a time limit, and a page script that did not load, since then nothing was running to say so. A read is now given up after 20 seconds and asked once more, then the page says the tracker did not answer; a save is never sent twice. `tracker/web/boot.js`, a small script loaded before the rest, waits for the tracker to answer and reloads the page once when one of its files does not load; if that does not help, it says so. Both cover every page, not only Reporting.

The report itself was slow too, and the server answers one request at a time, so everything else waited behind it. It read each ticket's comments and events up to several times. `readingOnce` (`tracker/pageData-common.mjs`) reads each once per answer: on a copy of the 12/29 database, All Projects over 30 days went from about 1.0 to 0.5 seconds and All Time from 1.2 to 0.7, with identical figures. Which of the two failures Dane met is not recorded.

Review found four gaps, fixed before merging: a saved Type made Reporting treat no answer as a refused Type and drop the filter; the stage colours and a release move could say "Not saved" when only the read-back had failed; the reload happened even while the tracker was still down; and a page that started late could still be reloaded.

A second review found that giving up on a stalled read could replace the page the reader had since moved to, with anything typed on it. Every draw of a page is now left behind when a newer page or filter pick begins (`leaveDraws` in `tracker/web/page-dialog.mjs`): its reads then draw nothing and show no error, whether they fail or answer late.
