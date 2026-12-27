## 2026-12-27 — Visual cue on Console: link icons between linked tasks (icons no longer cover each other)

In a crowded Queued area, some link icons landed on top of other link icons, so a click on the lower one opened the wrong box. Each icon now knows where the icons placed before it sit, and it treats covering one as much worse than covering part of a ticket's words. A corner icon also has more spots along the tile's edge to choose from when its corner is taken. Two tests pin it: two icons that want the same spot end up apart, and the page passes the placed icons along.
