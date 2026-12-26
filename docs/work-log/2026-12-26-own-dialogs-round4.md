## 2026-12-26 — Replace Spirality's browser pop-ups with its own dialogs

Round four of review on the dialogs. Three gaps were left where a page could be
replaced behind an open question. The List and the Console read the stage
colours as something the page can do without, and that read swallowed the
signal that a question had opened, so a Delete could be sent twice. Pressing a
link and then a Merge button while the old page was still on screen could leave
the list drawn under the Merge question. And a link pressed while a timed
refresh was reading could be mistaken for the refresh itself, so the page the
link asked for was never drawn.

Now the optional reads let the signal through, a page that is on its way out
answers any new question with no at once, and a link's draw forgets the timed
refresh's reads. New tests cover each of these.
