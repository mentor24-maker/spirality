## 2026-12-08 — Shrink Diagnostics to a highlights-only side panel (#472)

The Reporting page's Diagnostics panel had two explanation paragraphs and two
four-column tables, too much for a narrow side panel. It now shows only what
needs attention: a count of alerts, one line each, and only the health checks
that are not green. When everything is read and green it says so in one line.
A Show All Checks button still opens the whole list. If something could not be
read, the panel says "Cannot tell" and never claims all is well.
