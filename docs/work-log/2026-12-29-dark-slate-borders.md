## 2026-12-29 — Replace every light grey border in Spirality with dark slate

Spirality's boxes, tables, plain buttons and dividing lines were drawn in pale
greys that were hard to see. They now use one dark slate (`#475569`), the value
the shared Alphire rulebook adopted on 27 December from Dane's rule against
light grey borders. The old pale name, `--border-light`, is gone and every
place that used it now uses the dark one, so no border vanished. Hovering a
plain button now darkens its edge to black, and a disabled one keeps the dark
edge. The big tile prefix letters, which used the pale grey as a text colour,
got a colour name of their own so they look the same as before.

A new test fails if any border value is under 4.5 to 1 against the page,
card, box or hover backgrounds, or if the pale name comes back. The rulebook
table has a row for it.
