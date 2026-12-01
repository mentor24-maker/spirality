## 2026-11-30 — Check the person's role before filing tickets, changing projects or sending invites (#373)

The Bug Hunt review found that the tracker let anyone who could see a project
file a ticket straight into Queued, the status the build lane picks work from.
That skipped intake and Dane's "go", so a viewer or an outside client could put
their own text in front of the machine that writes code.

Now filing a ticket checks the person's role first. Reviewers and viewers are
told plainly that they cannot add tickets, and nothing is filed. People who may
file (contributors, editors, admins) still can, but unless they are the
project's operator, their ticket always starts in Requested, whatever status
they asked for, so it goes through intake like any other request. Dane and the
loops still choose the status as before. The New request form already filed
into Requested, so nothing changes on the page.

This is the first of two slices; the second puts admin-only checks on changing
projects, sending invites, setup answers and stage colours.
