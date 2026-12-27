## 2026-12-26 — Rearrange List|Lanes|Console navigation

The three view tabs at the right of the Tasks title row now read Console, List,
Lanes instead of List, Lanes, Console. One function draws those tabs on every
page that has them, so the change was one line there. The tests that pinned the
old order now pin the new one, and the design rules and the tracker description
that named the old order say the new one. Which view opens when "Tasks" is
clicked in the header is unchanged.
