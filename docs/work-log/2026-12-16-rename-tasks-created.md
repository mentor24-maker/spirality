## 2026-12-16 — The Tasks by Day chart says "Tasks Started" but counts tasks created: rename it "Tasks Created" (#527)

The Tasks by Day chart on the Reporting page counted tickets by the day they were created, but its words said "started", which reads as if work had begun. The key, a bar's hover text, the empty-range message and the screen-reader label now all say "created". No number changed, and "Who Started" / "Started By" (who began a ticket) stay as they were. A new test checks the chart never shows the word "started" to a reader.
