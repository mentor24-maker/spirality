## 2026-12-25 — Fix text alerts to make them mobile friendly

The "quiet ticket" alarm text (for example "PIC-11 has been quiet for 2 hours
in In review") arrived with two links: one that only opens at home on the
Mini, and one to the project's list on the main site. It now carries one link,
to that ticket on the phone page (the phone layout's own address,
`/mlist?ticket=PIC-11`, not the main site's ticket page). The home-only link is taken out of the
words. Other alarm texts, which name no ticket, keep their single link to the
project's list.
