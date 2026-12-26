## 2026-12-25 — Replace Spirality's browser pop-ups with its own dialogs

The tracker used the browser's own boxes for 17 "Are you sure?" questions (16 yes/no questions and one rename box). A browser box cannot be styled, so each looked different from the rest of the page.

Now every one of them opens Spirality's own dialog. It has a corner ×, closes on Escape, keeps the keyboard inside it, and hands the keyboard back to the button that opened it. The button names the act: Delete and Remove are red, Merge, Go, Approve and Close are green, Rename and Upload Again are blue, and Cancel is white. The questions keep their words.

The browser's box answered at once; the dialog answers a moment later. So nothing is posted, deleted or merged until the answer arrives, a second press while it is open does nothing, and the page's timed refresh cannot close it or change which ticket it is about. Tests cover Cancel, the ×, Escape and the named button for the dialog, the Merge question while the page refreshes behind it, and a check in `npm run verify` fails if a browser box is ever added again.

Opened in a real browser on made-up data (`node tracker/demo.mjs`): a ticket's Merge question (Escape, ×, Cancel wrote nothing; Merge posted once) and the Topics page's Delete question.
