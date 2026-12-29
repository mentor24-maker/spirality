## 2026-12-28 — Fit Reporting and Docs to phones and check every page

This is the last ticket of the phone set. I opened every page of the tracker in a phone-sized browser, 390 and 360 pixels wide, and none was wider than the screen. Reporting, API Usage and Docs already fit once the earlier tickets landed. Wide tables scroll inside their own box.

What is new is a guard. A list of every page address the tracker serves now sits in `tracker/phonePages.mjs`, with the check each passed. A test fails when the server answers a new page address that is not on the list, so a future page cannot skip the phone check. Two small test files also pin the Reporting and Docs phone rules.
