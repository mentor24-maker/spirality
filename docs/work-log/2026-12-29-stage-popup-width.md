## 2026-12-29 — Fix Pipeline Status Intake popup

The Pipeline Status pop-up's stage panels (Intake, Build, Review, Relay) were far wider than their text, because the table behind them was hidden but still took up its width. Now the table takes no room while a panel is open, so the box fits the panel. Back and Close sit side by side.

Each panel also got a face: a light blue header band (the same blue as the Pipeline Stages box) with the stage's icon, its name and one live line (when it next runs and how often it wakes, in the table's own words). The three "how it relates" notes became rows, each with that stage's icon.

A pop-up opened by hovering keeps its left edge, and resizing it no longer closes it by itself; it closes only once the pointer actually moves out.
