## 2026-12-22 — Production SQL waiting goes quiet after one text: keep it loud until it runs (slice 1 of 3)

Database changes that reach `main` but have not been run on production used to
be announced once, by one text among a hundred others, and then forgotten. Now
a project can report them under one reserved check name, "Production SQL". While
that report says `alarm`, every page of the tracker shows a red band at the top
naming the project and the files, the bell, tab title and favicon count it as
one thing waiting on Dane, and it appears in the Waiting on You list. It has no
close button: only a fresh all-clear report from the project's own check
removes it. If the check goes quiet, the band stays and says so, so silence is
never mistaken for safety. No ticket changes status. The morning text and the
My Move page are the next two slices.
