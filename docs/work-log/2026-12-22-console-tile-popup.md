## 2026-12-22 — Show a popup when resting on a Console tile

Resting the mouse on a tile on the Console map (or tabbing to it) now opens a small popup after a short pause. It shows the ticket's number and full title, a short description (its Brief line, or its first paragraph, cut to about 300 characters), and the useful facts: stage and time in it, next change, waiting on you or why it is held, type, feature, who is working it and the pull request number. A fact with no value is left out. The server shortens the description before sending, so the page never downloads whole descriptions. The popup flips to stay on screen, closes when the mouse or focus leaves or on Escape, and replaces the browser's plain grey tooltip. Clicking a tile still opens the ticket. Entries in a "+N More" list get the same popup.

### Rework: review fixes

The popup's details now sit one per line, as asked, instead of running together. The little grey browser tooltips that still showed on a tile's bottom strip are gone, so only the popup appears. A code comment that had ended up on the wrong constant is back above the function it describes.

Review round two: the popup no longer shows a dash. When the Console cannot work out a ticket's next change or how long it has been in its stage, that line (or the "for …" part) is now left out instead of printing "—".
