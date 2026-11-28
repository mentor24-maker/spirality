## 2026-11-28 — Rename a ticket's Kind to Type everywhere: the store, the API, the door, the page and the docs (SP-426)

Dane asked for the ticket field `kind` (Feature, Fix, Operational,
Documentation; SP-345) to be called `type`, with everything that uses it
brought along. It is now `type` in the store, the API, the door
(`--type`, and `type:` in `get`), `tickets --json`, the ticket page's Change
panel, the Tasks page's filters, the Reporting page (its Type picker and By
Type section), the loop contract and the loop skills.

The data came too. When the tracker starts, it renames a database's `kind`
column to `type` in place, so every ticket keeps its value, and the history
rows that recorded a change to it are relabelled `type`. A second start
changes nothing.

Other things that are also called a "kind" were left alone, because they
are not this field: whether an actor is a person or a machine, the kinds of
imported ids, button kinds, a merge verdict's kind and the Docs page's Kind
column.

**For now the old name still works.** StarCaster still runs its own copy of
the door (under its `loop/` folder), which sends `kind` and reads it back.
So the tracker reads `kind` on a filing or a change as `type`, the four
ticket answers that copy reads (a project's tickets, a filing, a ticket, a
change) carry `kind` beside `type`, `GET /reports?kind=` still works, and the
door takes `--kind` as `--type`. Giving both names with different values is
refused, nothing saved. The board, which outside sites read, says `type`
only; no outside site was found reading `kind`. A follow-up ticket, "Stop
accepting a ticket's old name Kind", removes the old name once StarCaster's
copy no longer uses it.

Specs written before today have a `## Kind` section; `loop-build` reads it
the same as `## Type`.
