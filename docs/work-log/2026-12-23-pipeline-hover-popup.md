## 2026-12-23 — In Pipeline Stage, make Pipeline Status popup on mouseover

The Pipeline Status pop-up used to open only when you clicked the Pipeline Stages box at the top of the Tasks and Console pages. Now it also opens when you rest the pointer on the box for about a quarter of a second. It appears just under the box with no grey backdrop, stays open while the pointer is on the box or the pop-up, and closes about half a second after the pointer leaves both. Clicking, Enter and Space still open it as before, and touch screens still tap to open. The old hover tooltip on the box is gone so it never covers the pop-up. This is the first of two slices; the clickable stages come next.

Review sent it back: opened by hover, the pop-up (wider than the box) ran off the right edge of narrower windows, hiding its last column and the close button. It now shifts left to stay inside the window and is capped to the window width.

**Second fix.** The pop-up was drawn underneath the List's header row and the Console map, so parts of it were hidden. A pop-up opened by hover is not placed on top of everything the way a clicked one is, so it now gets a layer height above the page's own parts and below the top banner, and gives it back when it closes. A test pins both.
