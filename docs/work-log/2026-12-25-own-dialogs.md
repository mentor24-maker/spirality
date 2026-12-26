## 2026-12-25 — Replace Spirality's browser pop-ups with its own dialogs

The tracker used the browser's own boxes for 17 "Are you sure?" questions (16 yes/no questions and one rename box). A browser box cannot be styled, so each looked different from the rest of the page.

Now every one of them opens Spirality's own dialog. It has a corner ×, closes on Escape, keeps the keyboard inside it, and hands the keyboard back to the button that opened it. The button names the act: Delete and Remove are red, Merge, Go, Approve and Close are green, Rename and Upload Again are blue, and Cancel is white. The questions keep their words.

The browser's box answered at once; the dialog answers a moment later. So nothing is posted, deleted or merged until the answer arrives, a second press while it is open does nothing, and the page's timed refresh waits while it is open, so it cannot close it, change which ticket it is about, or leave a button the question was holding behind. Pressing Back closes the question as a "no" instead of leaving it over another page. Tests cover Cancel, the ×, Escape and the named button for the dialog, the Merge question while the page refreshes behind it, and a check in `npm run verify` fails if a browser box is ever added again.

Opened in a real browser on made-up data (`node tracker/demo.mjs`): a ticket's Merge question (Escape, ×, Cancel wrote nothing; Merge posted once) and the Topics page's Delete question.

The review's smaller finds are fixed too: a click on the dialog's own padding no longer throws away a typed name, Enter while typing in Japanese, Chinese or Korean no longer submits early, the × is named Dismiss so a screen reader does not confuse it with the green Close, the question names the dialog, and the keyboard returns to the pressed button in Safari.

### Second send-back (same day)

Review found two holes left in the question dialog. A page refresh that was already reading when a question opened could still replace the page behind it, so Merge could be posted twice; and pressing Back at that moment left the question open over a different page. Now a timed refresh gives up the moment a question is open and tries again on the next beat, and Back or a link closes the question by what kind of call it is, not by a shared flag. Also fixed: dragging out of the Rename box no longer throws away the typed name, Safari's composing Enter no longer submits it, an ended session closes the question before the sign-in form draws, and two Topics tests that could no longer fail now check the real question.
