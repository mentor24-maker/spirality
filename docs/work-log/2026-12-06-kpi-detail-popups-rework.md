## 2026-12-06 — Open a popup with the details behind each Reporting KPI: review fixes (#441)

Review sent the popups back for two button-style rules. The four KPI labels now
count as their own listed kind of button (`kpi-open`, "a headline that opens a
details dialog") instead of borrowing the "link in a sentence" exception, and
they show the same visible focus ring as every other control when you tab onto
them. Two small polish items rode along: the Human Hours popup only says "N
finished tasks with no estimate" when N is above zero, and a popup's title
uses the timeframe's name ("Last 30 Days") instead of raw dates, keeping dates
only for a custom range.
