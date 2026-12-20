## 2026-12-16 — Show count per day on Reporting > Tasks by Day chart (#525)

Pointing at a bar on the Tasks by Day chart now shows that bar's number right above it and lights the bar with a soft glow in its own colour (blue for Started, green for Finished). Before, the number only appeared in the browser's slow hover tooltip. The tallest bar touches the top of the chart, so its number sits just inside the bar instead of being cut off. Nothing shows when nothing is hovered, and no other chart changed.

Rework: review found the number was drawn inside the stretched chart, so it came out squashed and the tallest bar's number was cut off. The numbers and glows now live in a separate layer laid over the chart that is not stretched, placed by percentage, with a little room reserved above the chart so the tallest bar's number shows in full.

Rework, round two: review found the new layer broke the chart's grid, so the scale, plot and dates came apart and hovering did nothing. The chart now pins its plot to the same grid cell as the number layer, a test guards that, and this time the chart was opened in a browser: layout intact, number and glow show on hover, and the tallest bar's number is fully inside the frame.
