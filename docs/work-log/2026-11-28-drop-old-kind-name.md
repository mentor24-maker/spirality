## 2026-11-28 — Stop accepting a ticket's old name Kind once StarCaster's copy of the door says Type (#355)

Earlier today a ticket's "Kind" was renamed "Type". To avoid breaking
StarCaster, which then still ran its own copy of the loop's ticket tool, the
tracker kept quietly accepting the old word too. StarCaster's copy has since
been deleted, and the copies left in WaveCenter, Normie and PressPlay were
checked and never use the word, so the stopgap is removed: the tracker now
turns away a ticket change that says "kind" instead of guessing what was
meant, and the ticket tool rejects `--kind` (and any other option it does not
know) rather than silently doing nothing. One name, everywhere, with nothing
left to remember about the old one.
