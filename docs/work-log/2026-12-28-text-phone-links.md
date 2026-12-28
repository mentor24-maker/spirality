## 2026-12-28 — Allow only phone page links in every text message

Dane kept getting texts that opened the desktop site. Two kinds of text still
carried such a link: the morning "PRODUCTION" text (it linked to the main front
page) and any alarm text whose words held some other address.

Now the morning text links to the phone page. More important, every text the
tracker sends passes one check on its way out: any address that is not the
phone page is taken out of the words, and if no phone page link is left, one is
added. A text the check changed is still sent, and the log says so in one line
that holds neither the number nor the words. If the check itself breaks, the
text is not sent and the failure is logged like any failed send. The next kind
of text anyone adds gets the same protection without remembering to.

After review: Review found three ways a non-phone link could still get into a text. The check now takes out a link ending `/mlist/` (the real page answers that with a redirect to the desktop front page), a `/mlist` link on any other host, and addresses written without `http://`, such as `www.` names and the home network's `.local` names. A text that needs nothing taken out keeps its spacing and logs nothing. The test text now carries the same public link a real text does.

Second review round: the check no longer cuts pieces out of file names such as
`.claude/settings.local.json` or `.env.local` (a `.local` name only counts when
it is a whole host name), and it now also takes out an address with no
`http://` that has a path (`github.com/o/r/pull/1`) or a port
(`localhost:4180/x`, `127.0.0.1:4180/t/SP-1`).

Third review round: the check was cutting machine names out of real alarm
texts ("Alarm on Spirality from mac-mini.local" lost its last word), so a
bare `.local` name with no port and no path is now left alone. A port only
counts as part of an address after localhost or a number address, or when a
path follows it, so "relay exit:127" and "notify.mjs:857" read as before.
A name that ends like a file (CLAUDE.md/DOCTRINE.md, Node.js/Bash) is no
longer taken for a web address. Tests cover each case through the real sender.
