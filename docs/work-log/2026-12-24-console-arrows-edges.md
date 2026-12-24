## 2026-12-24 — Adjustments to Console elements

On the Console map, each stage's name is now centered and a little larger, and
the count at its top right is larger too. The green arrows now run round the
outer edges of the stages: the two across the top sit just under the counts,
the two on the right stand just left of Ready to launch's count, the one up
into Building sits just right of the red arrow's tail, the one up into Queued
hugs the left edge, and the one down to Live stands just left of the arrow
into Rework. Every green arrow now crosses its border at the middle of its
shaft (not counting the arrowhead), where before the middle of the whole arrow
was on the border. Queued and Building leave a little more room at the bottom
so no tile can sit under an arrowhead. His pixel distances were turned into map
units at about 8 pixels to a unit.

Review sent it back once: the arrow down to Live was drawn over the word "Live",
which is centered in its wide area. It now stands further left (about 6 units),
still left of the arrow into Rework, and a new test keeps every green arrow out
of the middle band where an area's name is drawn.
