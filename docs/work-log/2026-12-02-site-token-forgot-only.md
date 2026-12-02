## 2026-12-02 — Limit an outside site's token to the Forgot Password call (#412)

An outside site, such as StarCaster's internet-facing page server, keeps a
tracker key so it can ask for password-reset emails. The tracker used to
treat that key like a loop's own, which could read every project and move,
delete or change tickets and lane settings. If the key ever leaked from the
site's server, all of that would have gone with it.

Now a site's key works for exactly one thing, Forgot Password. Any other
call made with it is turned away ("site-only") before the tracker reads or
changes anything, so the worst a leaked key can do is send reset emails. A
new test tries a dozen reads and writes with a site's key, checks each is
refused and nothing changed, and checks Forgot Password and the loops' own
keys still work as before. The guide for outside sites now says the same.
