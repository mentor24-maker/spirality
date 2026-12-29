## 2026-12-29 — Stop Reporting page getting stuck on Loading

Two failures left "Loading…" on Reporting for good, both reproduced in a browser: a read that stalled, since no read had a time limit, and a page script that did not load, since then nothing was running to say so. Which of the two Dane met is not recorded.

Each read that draws Reporting (its figures, and the sign-in check when it opens) is now given up after 20 seconds and asked once more, then the page says the tracker did not answer. Background reads, such as the Pipeline Status pod's, have no limit. A stalled read he has moved on from is dropped: it neither replaces the page he is on now nor shows an error over it. A kept Type falls back to Any only when the server refuses it. `tracker/web/boot.js`, a small script on every page that the page never waits for, waits for the tracker to answer and reloads the page once when one of its files does not load; if that does not help, it says so.

The report was slow too, and the server answers one request at a time, so everything else waited behind it. It read each ticket's comments and events up to several times. `readingOnce` (`tracker/pageData-common.mjs`) reads each once per answer: on a copy of the 12/29 database, All Projects over 30 days went from about 1.0 to 0.5 seconds and All Time from 1.2 to 0.7, with identical figures.

The time limit first covered every page. Review found that this made other pages misbehave (Docs and API Usage drawing over the page moved to, a posted Merge reported as "Not posted"), and Dane chose to limit it to Reporting. A stalled read on another page still waits as long as it takes.
