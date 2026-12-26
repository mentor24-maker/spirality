## 2026-12-25 — Show results on the rest of Spirality's pages in the message strip

The Projects, Users, Docs, Topics, Settings and API Usage pages used to write
a small note next to the button you pressed ("Saving…", "Not saved: …"). Now
they report in the same strip under the header as the Tasks pages, so a result
is always in the same place. A Save on Settings or on Edit Project that fails
says so and changes nothing on the page, so what you typed is still in its
box. A Settings Save that works shows the small "Saved" card. The sign-in,
Forgot Password and Set Your Password pages keep their message beside the form,
and a setup field's own note stays beside its box.

Empty lists on these pages now say what they would hold and why they are empty,
for example "No invites are open: every invite sent has been accepted,
cancelled or has expired, or none has been sent."

One leftover from the last ticket is fixed: on API Usage, if a row saved but
the page then could not reload, "Saving…" stayed on screen. It now says the
page could not be read again. The check in `tracker/messages.test.mjs` now
fails on any note beside a button apart from a short, named list with the
reason each stays.

Review sent it back with four faults, all fixed. When a save worked but the page
could not reload afterwards (Topics, Users, Projects, Project Details, Docs and
API Usage), "Creating…" or "Saving…" used to stay and the result was lost; now
one shared helper says what was done together with "The page could not be read
again". API Usage no longer claims "the change was made" after only a project
pick or Cancel. On Settings, a refused Save no longer vanishes when another row
saves: its words come back in red beside its own row and what you typed stays in
its box. Saving a row on any of these pages now leaves the page where you were
instead of jumping to the top. New tests run the shared helper rather than only
reading its source.

Review sent it back a second time with six more faults, all fixed. On Settings a
refused Save is now written in red beside its own row the moment it is refused,
so two refusals in a row both stay; a box you corrected (but did not save) keeps
the correction when another row saves; and a slow Save that is refused after
another row saved still finds its row and keeps what you typed. Closing the red
error with its × now drops the line beside the row too. Deleting a project no
longer leaves "Deleting…" showing when the page cannot reload afterwards, and
Edit Project, Add Project and the setup answers no longer show a green "Saved"
over a page that failed to load: the page's draw now says whether it worked.
A redraw that stops early (a project that is gone, no projects to show) still
shows what was done. New tests run the behaviour, not only the source text.

### Third review round

Two faults were left. On the Settings page, pressing × on one error also wiped the red lines of other rows whose errors nobody had closed, so a typed value could be lost without a word. Now each error on the strip carries the row it belongs to, and × drops only that row's red line; an error from anywhere else drops none. And when a project was saved but the page then failed to load, the result was lost: it is now shown with "The page could not be read again." New tests run both behaviours.
