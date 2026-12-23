## 2026-12-22 — On Tasks, make breadcrumb link to the correct view

Opening a ticket from the Console and then clicking the project name in the trail at the top used to land you on the project's List, not back on the Console. The ticket page now asks one small helper where that link should go: the Console when that was the last Tasks view you used, otherwise the project's Board or List exactly as before. A browser that remembers nothing still gets the List. The Projects page link is unchanged. A new test runs the helper against a Console, Board, List and empty memory to prove each answer.
