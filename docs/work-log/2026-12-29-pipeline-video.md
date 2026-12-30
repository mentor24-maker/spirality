## 2026-12-29 — Make pipeline videos on the Mini by project, type and dates

Dane's sped-up pipeline film used to be a set of scripts that ran from his
MacBook, reached the Mini over ssh and could only film everything or one day.
It now lives in the repository as one command that runs on the Mini:
`node tracker/film/make.mjs`, with a project, a type and either a start and end
date or All Time, the same choices as the Reporting page.

What it does differently from the old scripts:

- It reads a copy of the tracker's database, never the live file.
- Its closing count is Reporting's Tasks Completed for the same choices, and
  Won't Do, Duplicate and Test tickets no longer count (the old film counted
  them). Tickets already open on the first day start in the stage they were in.
- The caption on the film says which project, type and dates it shows, and when
  the early moves are only approximate.
- The film's length follows the date range, from one minute for a week up to
  four minutes for three months or more.
- It makes one film at a time, runs at low priority with three browsers, keeps
  the newest five films beside the database, and always cleans up after itself.
- Before a film is saved, a separate check works the numbers out again from the
  database rows and compares them with Reporting and with what the film ended
  on. A film that fails is never saved.

The Python steps became plain Node. Nothing about a person's computer, a ticket
or a project is typed into the code. `docs/PIPELINE_VIDEO.md` explains it. The
button on Reporting is the next ticket.
