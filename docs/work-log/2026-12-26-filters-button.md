## 2026-12-26 — Add a Filters button to the Console and Search bars

The Console and Search pages each had a row of filters that was too long to fit
on one line: the Console's was three rows tall on a 1024-pixel window, and
Search's was two rows tall even on a wide one. Dane's rule is that a filter bar
never wraps, so these two now use the last step of the rule: a small **Filters**
button.

When the filters would not fit on one line, the bar now shows only the Search
box, the Filters button and a Clear button. Everything else (the pickers, and on
the Console the Features color key) sits in a small panel under the bar that the
button opens. The button shows how many filters are in use ("Filters (2)"), and
Clear puts them all back to Any and empties Search. The panel opens and closes
with the mouse or the keyboard (Escape closes it), stays open when the Console
redraws itself, and is built as one shared piece of code so another page can use
it later.

This also fixes the leftover from the last filter-bar change: the Project picker
on Search was held at a fixed width and would have cut a long project name.

**Review fixes.** The Project width fix on Search had not actually taken effect,
because an id in the Project rule's selector made that rule stronger; the id is
gone from it and the width now frees up for real. Escape now closes the panel
wherever the keyboard focus is, a pick in the panel puts focus back on the Filters
button after the page redraws (a picker holding focus stopped the Console's
minute refresh), and resizing the window no longer drops focus
out of an open panel.

**Second review.** A ticket number that finds nothing now closes the open panel
so its message is not hidden behind it, and Search's own box is no longer given
focus over an open panel.
