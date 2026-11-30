## 2026-11-29 — Add an overview text to each project (#365)

Each project's Overview page now opens with the project described in its
owner's own words. The Edit Project form has a new Overview box; whatever is
typed there (with the same simple formatting a ticket's description allows:
bold, links, lists) is saved with the project and shown at the top of the
Overview page's left column, above its key links. A project nobody has
described yet says "No overview yet." with a link straight to the box.

It matters because the Overview page was all numbers and links: now someone
landing on a project can read what it is for first. Older copies of the
tracker's database pick up the new, empty field on their own when the tracker
starts, and a save that did not stick is said on the form rather than passed
over. No overview was written for any project: those are Dane's to write.
