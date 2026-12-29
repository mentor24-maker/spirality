## 2026-12-29 — Add annotations on the Tasks by Day graph on Reporting

Every bar on the Tasks by Day chart can now be clicked (or reached with Tab and opened with Enter or Space). It opens a large dialog: on the right, the exact tasks that bar counts, in a box that scrolls when the list is long; on the left, a form to add a note about that day with every note already written listed under it (the form shows only to someone who may save one). The tasks come from the same pass that counts the bar, so the number on the bar and the length of the list can never disagree.

A note belongs to a calendar day and a project (or to all projects), so both bars of a day show it, and a day with a note carries a small dot on the chart that appears as soon as the note is saved. Notes are stored in a new table in the tracker's database (an existing database just gains the table). Only a signed-in person with a role that may edit tickets can write one; a loop sign-in is refused, and a person limited to some projects never sees or writes a note outside them. The author or an admin can delete a note after a confirmation. Notes are shown as plain text, so typed HTML never runs.

**Second send-back (same day).** The small mark on an annotated day now answers
a real mouse click, and it opens a bar that is switched on and has tasks that
day instead of sometimes an empty one. While a save is waiting on the server,
the dialog cannot be closed, so a failed save is always said next to the text
typed, and a second annotation typed in a reopened dialog is never wiped. The
"Saved." and error line moved out of the form, so a failed delete is heard too.

**Second send-back.** Saving or deleting an annotation now locks the dialog until the server answers: the box can't be typed in, Escape and the close button wait, and a failure is always said beside your text (or in the page's message strip, with the text, if the dialog is gone). The old chart ignores clicks while new figures load, so a redraw can't wipe a half-typed note. The task list's column headings now stay at the top while the rows scroll.
