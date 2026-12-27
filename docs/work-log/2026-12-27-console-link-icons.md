## 2026-12-27 — Visual cue on Console: link icons between linked tasks

Tasks in the Queued area of the Console that wait on each other now show a small round link icon. When the two tiles sit side by side, or one above the other, the icon sits on the gap between them. When the other task is further away, in another stage, hidden under "+N More" or filtered out, the waiting tile gets one icon in its top left corner instead.

Clicking an icon opens a small box that says which task waits on which, names both, gives the stage the other one is in now, and says why. The why comes only from what the tickets already say: the sentence written under the "Waits on:" line, whether both came from one request, and which files both will change. When none of those applies, the box says "The ticket does not say why" rather than guessing. Resting the cursor, or keyboard focus, on an icon outlines the tiles it joins, so a link to a far-away tile can be followed by eye.

Behind it, the Console's answer from the server carries a new `waitsFor` list on each Queued ticket. A ticket in a project the reader may not see is given by its number alone. The icon's position is measured from the drawn tiles so it avoids the ticket number, the "Waiting" marker and the ribbon's words, and it is worked out again when the window changes size.
