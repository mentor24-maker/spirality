## 2026-12-08 — Additional metrics for KPIs pod on Reporting (#480)

Review found the three new figures under the Key Performance Indicators were
a little off-centre: the grid's columns come out different widths, so a figure
spanning two of them did not land on the gap between the figures above. Each
new figure now lines up with the figure to its left, is pushed to that
figure's right edge, then shifted by half its own width plus half the gap, so
it is centred on the gap whatever the numbers are. On a narrow window the
shift is switched off and they stack as before.
