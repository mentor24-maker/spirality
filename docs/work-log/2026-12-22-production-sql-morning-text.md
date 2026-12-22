## 2026-12-22 — Text the alert phone each morning while production SQL waits

Before, one text went out when database changes reached the main code but had
not run on production, and it sank among the 60 to 170 other texts the phone
gets in a day. Now, for every project whose "Production SQL" check says files
are waiting (or whose check has stopped reporting after saying so), the tracker
texts that project's alert phone once each morning, from 8 AM Mountain, with
`🔴 PRODUCTION` on the first line, then the project and what waits, then the
tracker link. It keeps going every morning until the check reads production and
finds nothing missing. The day of the last text is kept in the tracker's
database, so a restart never sends a second one, and a text that fails is
logged as not sent and tried again an hour later.
