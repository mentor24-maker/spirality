## 2026-11-28 — Add project icons to the Waiting on me CRUD table (#356)

The Waiting on You page (the bell) lists every ticket that needs Dane, with
a Project column that used to be plain text. Each row's Project cell now
shows that project's small icon before its name, and the icon and name are
one link to the project's task list. From a waiting ticket, one click now
reaches everything else in its project.

The page gets each project's icon address from the same answer that lists
the waiting tickets. It draws the icon only when the address is an ordinary
web address, so a project with no icon (or a bad one) shows its name alone,
still a link, and never a broken picture. A new test checks that every row,
in both tables on the page, carries its project's icon or says it has none.
