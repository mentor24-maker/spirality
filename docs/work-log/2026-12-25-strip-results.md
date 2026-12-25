## 2026-12-25 — Show results on Spirality's Tasks and ticket pages in the message strip

Until now, most buttons on the pages Dane works from wrote a small note next to
themselves ("Saving…", "Saved", "Not posted: …"), so a result could be missed
or sit in a corner. Now the List, Lanes, Console, Search, Task Details and the
Add Task box all report in the one strip under the header, the way the
Settings page's colour Save already did. A failed answer, comment or new task
says it failed and keeps what was typed. An error stays until its × is
pressed (or the same thing is tried again, or another page opens); the
half-minute refresh never removes it. A page that cannot read its own data
still says so in place of that page, not on the strip, so several failures
at once are all visible.

Nothing the Merge, Go, Close and answer buttons do changed; only where they
report. The other pages (Projects, Users, Docs, Topics, Settings, Reporting)
are the next ticket, and the check that stops new notes now allows fewer.

Review round: a "working on it" line (such as "Suggesting titles…" or "Filing…") now stays on the strip until its step ends, instead of vanishing after four seconds and leaving a blank strip during a slow wait. Only a finished result closes itself. The List's message no longer ends with two full stops when the server's words already end in one.

Second review round: a filed task no longer leaves "Filing…" on the strip after the ticket is filed and the page redrawn, and being signed out in the middle of a step now empties the strip, so a "Posting…" line is never left above the sign-in form.
