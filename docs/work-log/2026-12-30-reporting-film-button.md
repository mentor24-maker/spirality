## 2026-12-30 — Add pipeline video button beside the filter bar on Reporting

Reporting now has a small video icon just to the right of the filter bar, for
admins only. One click makes the sped-up pipeline film for whatever Project,
Type and dates are showing. While it is made the icon shows the percent, and you
can leave the page: the film is made by a separate run, so even a tracker
restart does not stop it. When it is done the icon becomes a play button that
opens the film on the page, with Download, Make Again and the other kept films.

Only one film is made at a time, and a second click says so plainly. A film that
fails shows why and is never offered. The tracker streams films from disk in
parts, so skipping ahead works and a 300 MB film never sits in memory. The demo
has a stand-in that makes a tiny test pattern in a few seconds, so the button
can be tried without Chrome or ffmpeg.

**After review:** the Download button now saves the film instead of taking the page to Waiting on You. Each failed film is reported once, and never again on a reload. A film that finishes after the tracker restarted now gets its end in the log. The button no longer sticks on "Checking" when the first answer is lost. A killed run says it stopped before it finished, never a progress line. A new film cannot start while the last run is still tidying up. An expired sign-in shows the sign-in screen.
