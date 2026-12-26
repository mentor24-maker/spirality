## 2026-12-26 — Check every Spirality screen against the Alphire UX rulebook

This is the last of five tickets that bring Spirality's page onto the shared
Alphire look. I opened the pages in a real browser with made-up data, at 1440
and at 1024 pixels wide, and checked each one against the shared rulebook, rule
by rule.

What the walk found and fixed:

- At 1024 pixels the black header ran 18 pixels past the window, so the Sign Out
  button was cut off and every page scrolled sideways. The header now takes
  smaller gaps on a narrower window and fits.
- The Docs page's reference filter wrapped onto two or four rows. It is now one
  row, with its hint moved under it.
- A project list that was empty because someone is on no project said that no
  project exists. The Topics, API Usage, Docs, Tasks and Projects pages now say
  which it is.
- On Settings, a value typed while a Save was still being answered was replaced
  by the refused one. It now keeps what was typed last.
- Three styles no page used were removed.

What it left for later: the Tasks filter bar still draws on two rows at 1024
pixels wide (SP-769), and the Projects, Users and Topics lists have no search or
sorting yet (SP-770).

The doctrine's last section is now a table by rule number: met, an exception
Dane asked for (with its ticket), or a gap (with its ticket), and what checks
each one.

Review round 1: the grey bell on the black header now uses the header's quiet
grey, so it reads as clearly as the menu beside it. Two leftover comments in the
colour list were removed, and one comment moved back above the function it
describes. The record of filter bars now names every bar that draws two rows
(List, Lanes, Waiting on You, Reporting, Console and Search) with its ticket,
and the sign-in page and Waiting on You were walked at both widths (neither
scrolls sideways).
