## 2026-12-11 — Keep the lane warning honest for the 5-hour limit too (#501)

Review found that the red warning named the weekly limit but not Claude's "5-hour limit" line, so a lane stopped by that one still said only "keeps failing". The pattern now accepts a number in the limit's name, and the test covers the 5-hour and session wording. The warning's reduced-motion rule also moved into the page's one reduced-motion block so the existing animation test passes.
