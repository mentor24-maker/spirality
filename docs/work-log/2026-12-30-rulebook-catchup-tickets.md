## 2026-12-30 — File catch-up tickets in each project when Alphire UX changes

When the shared Alphire UX rulebook changed on 27 December, seven projects were never told, and nobody noticed until pale lines showed up on a Spirality page. Now each project's relay (the job that wakes every ten minutes) checks once an hour whether its project's copy is behind, and files one catch-up ticket in that project's own queue when it is.

Each project records the rulebook version its copy matches in a new setting, `rulebookCommit`; Spirality's own file also says where the rulebook lives and which files matter to an app (`sharedRulebook`). A change to any other file there files nothing. The ticket lists the old and new version with a comparison link, each shared value that was added, changed or removed (kept apart from the "look" values), and the merged changes to the rulebook text. While one ticket is open, a further change adds a single comment to it instead of a second ticket, and Dane's two statuses are left alone. A project with no version recorded gets one ticket asking it to record one, which is how the projects not yet on board come on.

If GitHub or the tracker cannot be read, a version is unknown to GitHub, or a ticket was closed as done while the project is still behind, the step says `FAILED` and raises the existing failed-job alarm instead of saying "up to date". Spirality's own test now reads its recorded version from the setting rather than keeping a second copy, and the old paragraph in the UI doctrine that said StarCaster and Spirality copy rule changes to each other now describes the catch-up tickets.

### Review fixes

The first review sent this back with ten points, all now fixed:

- A check that finds the project up to date now marks the hour done, so the relay's ten-minute passes stop asking GitHub every time.
- Before raising "closed as done but still behind", the check asks the project's current `main` what it records, so a catch-up that has only just merged no longer causes a false alarm.
- An open ticket whose commit line cannot be read is no longer treated as up to date; it gets one comment worked out from the commit the project records.
- Only tickets closed as done or won't do count; a Duplicate or Test close is passed over. A change that landed while the ticket was being built files the next ticket instead of alarming.
- A good real run clears the six-hour alarm reminder.
- Only the open ticket and the newest decided closed one are read, GitHub's 300-file limit is a failure rather than "up to date", renamed rulebook files are matched under both names, and a commit subject naming a `.sql` file is hidden.

The second review sent it back with six more points, all now fixed:

- A ticket that closed through a normal merge has no recorded outcome. The check now counts that as "done", so a finished catch-up that left the project behind raises the alarm instead of filing a duplicate. Won't do stays quiet.
- Before filing a new ticket, the check also asks the project's current `main` what it records, so work that merged earlier in the same pass cannot cause a stray ticket.
- A project that follows no rulebook can now finish its "record the version" ticket: that ticket's finish line accepts `"none"`.
- If a ticket carries several update comments, the check compares the project's recorded commit with all of them, so a middle one no longer triggers a false alarm.
- A commit subject holding a web address is hidden, since the ticket door refuses branch links and would have failed on every pass.
- A catch-up ticket now carries a `Filed by: rulebook check` line, and only tickets with it count, so an ordinary ticket someone tags `rulebook` cannot absorb the comments.

Round four of review: an open ticket tagged `rulebook` now always stops a second one being filed (even if its text was lost), a stranger's closed ticket no longer hides ours, a failed read of the project's main is reported instead of ignored, and the update comment and manifest note say what a project with no version should do.
