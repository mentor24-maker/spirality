## 2026-12-05 — Make mobile alerts link to https://spirality.alphire.agency/list/ (#431)

The texts the tracker sends to Dane's phone (a ticket waiting on him, and the
`ALARM:` text from a Team chat ticket) used to link to
`http://mac-mini.local:4180`, an address only the home network can reach. They
now link to the project's public page address (`https://spirality.alphire.agency`
for Spirality), the same one the invite and reset emails already use. The
ticket link in each text goes to that project's list
(`/list/<project slug>`), and the phone page link to the ask
(`/mlist?ticket=<id>`) moves to the public address too. A project with no
public address set still gets texts, linking the old way. The hand-over email
is unchanged.
