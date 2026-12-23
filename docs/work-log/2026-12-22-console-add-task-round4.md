## 2026-12-22 — Include Add Task bar in Tasks > Console (fourth pass)

The Console still stopped updating when a half-written task was saved in the Add Task box: the page opened the box by itself and put the cursor in it, and the page reads a cursor in a field as "he is typing, don't redraw". Now a box the page opens for a saved draft leaves the cursor alone.

The rule from last pass that froze the Console whenever anything in the Suggest side had focus is gone. The page now waits only when it must: while the box is past its first step (suggested titles on screen, or a typed title after a failure), so his choices are not wiped, and for ten seconds after a Suggest row is moved, so a reorder is not interrupted. Clicking a button and then just watching no longer freezes the countdowns.
