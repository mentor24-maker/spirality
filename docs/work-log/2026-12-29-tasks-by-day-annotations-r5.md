## 2026-12-29 — Add annotations on the Tasks by Day graph on Reporting

Fourth fix round on the annotation dialog. Three faults remained when a save was slow and then failed:

- Pressing Escape twice during a save still closed the dialog. The Add Annotation button was switched off, which made the browser drop the keyboard focus out of the dialog, so the dialog never heard the second Escape. The buttons are now marked busy without being switched off, and a held Escape is also stopped on the whole page.
- The fallback message was blank, so a failed save showed no words. It now carries its text.
- A late reply could land on a later opening of the dialog and clear the box or say "Saved." on the wrong day. Each opening now has its own number, and a reply for an earlier one goes to the page's message strip instead.

Checked in a real browser on the demo tracker with a slow failing save: two Escapes left the dialog open, and it then said "Not saved" with the typed text kept.
