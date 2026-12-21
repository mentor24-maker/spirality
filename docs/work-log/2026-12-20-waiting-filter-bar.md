## 2026-12-20 — Add filter bar to Waiting on You page (#573)

The Waiting on You page (the tracker's home) now has a filter bar, so Dane can
narrow a long list to one project, one status, a ticket he types part of, or
tickets last changed between two days. It works on the list the page already
has, so nothing new is asked of the server, and it covers both tables on the
page. If the filters hide everything, the page says so and offers Clear
Filters. The bell and tab counts still count every ticket waiting on him,
filtered or not, so he never under-counts what needs him. Days are read in
Mountain time, the same clock the Last Change column shows.
