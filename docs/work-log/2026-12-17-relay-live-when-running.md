## 2026-12-17 — A tracker change goes Live only once the Mini runs it

When a merge changed something the tracker server loads, its ticket said Live
at the merge, but the Mini kept serving the old page until it restarted. Now the
relay leaves such a ticket where it is, with one note saying it goes Live once
the tracker is running it. Each later relay pass asks the running tracker which
commit it is on (the page added in the previous ticket); when that commit holds
the merge, the ticket moves to Live with a second note. If fifteen minutes pass
with no restart, one note and one bus line say so, and the relay keeps checking.
Merges that change only docs, skills and the like still go Live at the merge,
and a read that fails never counts as "running".

## 2026-12-17 — Round 3: the bus no longer says Live for a held merge (#545)

When a merge touched files the tracker loads, the ticket was rightly held, but the message the relay posts to the bus still said "ticket set to Live". That was the same early "Live" this ticket exists to stop, just in a different place. The bus line now says the ticket is held until the tracker on the Mini is running the merge. A test pins the wording.
