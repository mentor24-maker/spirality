## 2026-12-24 — Keep Waiting, Usage, Docs and Reporting filters after a refresh (review fix)

Review found that on Waiting on You, if the kept filters hid every row, the page showed "No tickets match these filters. Clear Filters" but clicking the link did nothing until a filter was changed. The link's click was only wired after a repaint. It is now wired once on the whole list area, so it works on the first draw, after a refresh and after the page redraws itself, and it empties both the filter bar and the kept choices.
