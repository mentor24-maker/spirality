## 2026-12-22 — Make arrows on Console clickable to documentation popup

Every green and red arrow on the Console map now opens a small help window when you click it (or Tab to it and press Enter or Space). The window is titled with the move the arrow shows, such as "Queued → Building", and explains in plain words who makes that move and what the ticket waits on next. Where the text mentions another arrow, the name is a link that swaps the window to that arrow's help. Escape, the × or Close shuts it, and focus goes back to the arrow.

Each route's help text lives beside the route in the code, so the arrows and their explanations cannot drift apart. A test fails if a route has no help, if help runs past 80 words, or if a link names a route that does not exist. The line under the map now says "Click an arrow" instead of "Hover an arrow".

Review found the keyboard focus ring on an arrow drew about 16 pixels thick and hid the area name, because the map is stretched. The ring is now drawn by thickening and recolouring the arrow itself. Clicking a link inside the help window also keeps keyboard focus, now on the window heading.
