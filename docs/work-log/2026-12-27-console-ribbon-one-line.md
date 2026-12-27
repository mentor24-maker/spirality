## 2026-12-27 — Keep every Console tile ribbon on one line

SP-779 gave "Round N" a line of its own on a tile's ribbon, with the next change and age under it. Dane asked for one line, always. Now the stage word sits on the left, the age on the right and the next change between them. When they do not all fit, the next change is left out first, then the age, and the words get slightly smaller on a small tile. The stage word is never cut; "Feedback Received" says "Feedback" on a tile too narrow for both words. The tile's popup still says everything.

It is done in the stylesheet alone, so it holds as the window is resized. Measured in headless Chrome at tile widths 81, 92, 105, 120 and 138px, nine kinds of tile each: no ribbon was taller than one line, no stage word was cut, and the ticket number was never covered.
