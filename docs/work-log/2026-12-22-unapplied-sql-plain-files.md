## 2026-12-22 — Move StarCaster's unrun SQL file check into Spirality

Some projects ship database changes as hand-run SQL files that keep no record of what has run. Nothing checked that the second half happened, so a merged feature could go live while its tables did not exist.

The check that finds this used to live only inside StarCaster. It now lives in Spirality (`lib/unappliedSql.js`, with its tests). Spirality's production reader (`lib/productionSql.mjs`) uses it for any project whose manifest says its files are "plain files": it reads which tables and columns production has, and names every file that declares something production lacks. If production cannot be read, it says "cannot tell" and never passes.

Anything that was StarCaster's own (its folder, its list of deliberately unrun files) is now a manifest setting, so the code names no project. StarCaster's watch script and its noticeboard posting were left where they are on purpose; a later ticket in its queue retires them. Only the judging and ordering rules moved, and what they decide did not change.
