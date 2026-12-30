## 2026-12-30 — Add Roles column to Users CRUD table

The Users page now uses its whole width. The two tables, Users with an Account and Open Invites, used to stop at about half a screen and leave a blank strip on the right; that limit is gone.

The "Owner" and "Operator" tags that sat beside project names have moved into their own column, Project Roles, with one line per role such as "Owner: StarCaster, WaveCenter". The Projects column now shows projects only, and an admin's bold line reads "All projects" because the Role column already says admin.

Three new columns answer questions people had: Open Tasks (tickets assigned to the person that are not Live, counting only projects the viewer may see), Last Active (the time of their newest comment or ticket change; reading pages does not count) and Joined (when they used their invite or setup link, or "not recorded"). All three are worked out from data the tracker already keeps, so nothing new is stored. The new columns sort from their headings, and the search box finds "owner" and "operator".
