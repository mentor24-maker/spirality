## 2026-12-26 — Keep the Tasks filter bar on one row at 1024 pixels wide

Third pass on the one-row filter bars. Review found two things. First, List and Lanes had only 10 pixels to spare at 1024, so a page scroll bar (15 pixels) pushed Search onto a second row. Smaller gaps, smaller box padding and a slightly narrower standard picker now win back well over 15 pixels; the bars were measured at a page width of 1009 as well as 1024, 1280 and 1440, and all stay on one row. Second, pickers with fixed long choices were cut beside empty space. Status on Waiting on You is now wide enough for "Needs your input" at every width, and Type and Started widen once the window is 1280 wide or more. At 1024 a cut choice still shows its full words on hover.

### Round 4

Reporting's Type picker never widened, because the rule looked for a picker named "type" and Reporting's has only an id. The rule now names that id too, and the test checks the id is really on the Reporting page. Search's pickers had also shrunk by accident from the tasks bar's narrower width; they are back to the width of their choices.
