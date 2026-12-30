## 2026-12-29 — Fix Pipeline Status Intake popup

The Pipeline Status pop-up's stage panels (Intake, Build, Review, Relay) were far wider than their text, because the table behind them was hidden but still took up its width. Now the table takes no room while a panel is open, so the box fits the panel. Back and Close sit side by side.

Each panel also got a face: a light blue header band (the same blue as the Pipeline Stages box) with the stage's icon, its name and one live line (when it next runs and how often it wakes, in the table's own words). The three "how it relates" notes became rows, each with that stage's icon.

A pop-up opened by hovering keeps its left edge, and resizing it no longer closes it by itself; it closes only once the pointer actually moves out.

**Review fixes.** The pop-up's left edge is now set once when it opens and kept through every stage, swap and Back (it moved before, and left the pointer outside the box). The blue band is a plain block, not a page-banner `header`, so it no longer sticks over the text when the pop-up scrolls. When the Pipeline Status read fails with a stage open, the message shows once, not twice. Moving the pointer straight out of the browser window now closes a hover pop-up even with no further movement.
