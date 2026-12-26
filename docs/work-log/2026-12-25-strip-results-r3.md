## 2026-12-25 — Show results on Spirality's Tasks and ticket pages in the message strip

Review sent this back a third time, and it was right. Three things are now fixed.

- Deleting a ticket could leave "Deleting AL-10…" on the strip for good if the page
  could not redraw afterwards. It now says the ticket was deleted and that the page
  could not refresh, or sends you to sign in if you were signed out.
- A Save on Task Details and on the List now shows the small card that fades by
  itself, the same as Settings, instead of the plain strip. Errors stay on the strip.
- A page that quietly fails to refresh used to look current when it was not. Now,
  when the timed refresh cannot read something, the page stays as it is and a line
  at its top names every read that failed. The line goes when a later refresh works.

The doctrine page now describes progress lines and lists the pages that are on the strip.
