## 2026-12-26 — Replace Spirality's browser pop-ups with its own dialogs: round 5, buttons work on a freshly opened page

The last review found that after you open a page, its Merge button ignored presses until the count in the header had finished loading. That was a blink on the Mini but about half a second on a slow phone connection. The page now stops treating itself as "on its way out" as soon as it is drawn, instead of when the header counts have answered, so a press right after a page opens asks its question as usual. A test now runs that order of events.
