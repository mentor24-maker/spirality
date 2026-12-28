## 2026-12-27 — On Task Details, add a field to write my own title

Click the star after a ticket's title and there is now a "Write My Own Title" field, ready at once, with the three suggestions above it. Type a title and press Enter: the ticket is renamed. The field stays if no suggestion comes back.

The titles you choose now teach the system. Your newest 20 title changes, old and new, are sent with every suggestion, and the loops are told to read them before they name a ticket. Only changes made by a project's operator count, and nobody is shown one from a project they cannot see. They stay in the tracker, not in this repository.

The title rule also has a new first test: would someone who has never opened the ticket understand it? A title may no longer use names the spec made up for screens or buttons that do not exist yet, which is how "Add Mark as Run buttons to Database Setup in Settings" came about.

Review found three rough edges in the box, now fixed: a title you had typed no longer disappears when you change something in the Change panel (it and the cursor are carried across, like the reply box); closing the box and opening it again while titles are still being suggested now waits for and shows that run instead of an error; and once you send your own title, late suggestions are held back so a second click cannot send a second rename.

A second review found three more: a rename that worked no longer reopens the box and starts another run; changing something in the Change panel while titles are being suggested now keeps that run (or its three titles) instead of asking again; and after a refused rename the cursor goes back to your own field, never to a suggestion. Posting a comment still clears a half-typed title, as it clears the other half-typed fields.

A third review found four more, now fixed: if you change a title twice, the example now pairs your final title with the title that stood before your first change (not your own first attempt), and leaves it out if you changed it back; signing out during a run no longer leaves the star stuck on "Suggesting titles…"; clicking the star again no longer shows an old failure or titles for a description that has since changed; and clicking the star just after a rename waits for the run still going instead of being refused.
