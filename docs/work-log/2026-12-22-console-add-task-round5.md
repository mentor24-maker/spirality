## 2026-12-22 — Include Add Task bar in Tasks > Console (fifth pass)

The Console redraws itself every minute to keep its countdowns current. When that redraw put the Add Task box back open, the page's own reopening was read as Dane opening it, so the cursor jumped into the Description field and the countdowns stopped. Now a box the page reopens is marked as page-opened, so focus stays where it was and the Console keeps ticking. A test pins the mark.
