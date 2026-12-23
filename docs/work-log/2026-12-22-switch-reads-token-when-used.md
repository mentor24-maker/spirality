## 2026-12-22 — Turn on Switch Account on the Settings page (rework)

The first change named the token file, but the tracker only looked for that file
once, when it started. A token made after the merge would not have turned
Switch Account on until some later restart. Now the tracker looks for the file
each time the control is shown or used, so Dane can make the token at any time,
reload Settings, and the control is on. The setup docs say so.
