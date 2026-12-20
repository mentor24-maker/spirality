## 2026-12-06 — Modify formula for  Human Hours in Reporting KPI (#456)

The Full-time Coders figure on the Reporting page used to spread the human hours over every day in the timeframe, weekends included. It now spreads them over working days only, counted as 5 in every 7 days, assuming a 5-day, 40-hour week. So 120 hours over 30 days now reads 0.7 coders instead of 0.5. The popup that opens from the figure shows the same sum written out, and the note under the box explains it. The plain Human Hours total and the per-day column are unchanged.
