## 2026-12-07 — Allow filter on type for suggested tasks (#468)

Suggest Next Tasks used to answer with whatever it thought came next. The box
now has a Type picker: choose Feature, Fix, Operational or Documentation and
the suggestions are of that type only. "Any Type", the default, works as
before.

Claude is told which type is wanted, and anything of another type is thrown
away before it is shown, so a stray one never appears. A short list is still
shown; an empty one says so and offers Try Again. The choice is remembered in
the browser, and the last list says which type it was for.

After review: the suggestion instructions now show the type field in the shape
Claude copies, an answer that leaves every type off says exactly that (instead
of "no fixes this time"), and the demo site filters by type like the real page.
