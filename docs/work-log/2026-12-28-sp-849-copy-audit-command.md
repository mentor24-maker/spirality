## 2026-12-28 — Copy the /audit command into the Spirality repository

`/audit` checks one project for bugs, security holes, confusing pages, wasted
work and missing tests, at a light, standard or deep level, and gives Dane one
ranked report. It lived only on the MacBook, so the Docs page could not list
it and the Mini could not follow it. It is now in `commands/`, copied with
`npm run commands:copy` and read in full first, because this repository is
public. The monthly audit tickets (SP-850 and SP-851) build on this copy.

The first copy would also have undone two earlier changes to `/my-move`. They
were made to the copy here (#460 and #592) and never installed on the MacBook,
so the original there was still the November version, without the check for
database files waiting to be run. The MacBook now has the current version, and
the copy here is unchanged. When a command's copy is changed in this
repository, the original on the MacBook has to be updated too, or the next
`commands:copy` puts the old one back.
