## 2026-12-26 — Add search and sorting to the Projects, Users and Topics lists

The Projects, Users, Topics and Tags tables could grow without limit, and none of them let you find a row by typing or put them in order. Each now has a blue "Search:" bar above it, headings you click to sort (click again to reverse, with an arrow showing which way), and a line under the table counting the rows ("3 of 12 projects" while searching).

What it feels like in use: typing narrows the rows as you go, matching any part of a word in either case. The search words are remembered in the browser, and both the search and the sort survive the page redrawing itself after a change such as adding a member. Topics and Tags each have their own bar and do not affect each other. A row you are editing keeps its unsaved words, and stays on screen, while you search or sort. A new topic or tag that your search would hide clears the search so you can see it.

Underneath, one shared piece of code does the searching, sorting, headings and count line for all four tables, so they cannot drift apart. The row buttons (Add Member, Remove, Role, Add to Project, Edit, Delete) now listen on the table body, so they still work on whichever row the search or sort has put where. The Console and Search "Filters" fixes left over from the previous ticket are not part of this change.
