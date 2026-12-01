## 2026-11-30 — Let only an admin change projects, send invites, edit setup answers or change stage colours (#379)

The Bug Hunt review found that some of the tracker's settings checked only
that the caller was a signed-in person, never what their role was. A viewer,
or someone signed in from an outside site, could point a project's alert
email and phone at themselves, change its repository or owner, delete an
empty project, send as many invites as they liked, rewrite a project's setup
answers before Dane ran the setup, or recolour the stages.

Now those are an admin's alone. Anyone else gets a plain "only an admin can"
refusal that names them and their role, and nothing is changed. The loops
keep their own refusal, as before. Dane is the admin, so nothing changes for
him; a new test signs in as an editor, a contributor, a reviewer and a viewer, tries
every one of these, and checks that nothing moved.

The tracker's API reference (`docs/TRACKER_MVP.md`) now says the same:
those routes take an admin's sign-in only, and name the two refusals.
