## 2026-12-17 — Updates to Weekly Report formatting - Report formatting (#543)

The tracker's pages can now draw two more kinds of Markdown: tables (lines
like `| a | b |` with a `| --- | --- |` line under the first) and links to
other tracker pages (`[SP-12](/tickets/SP-12)`), which open in the same tab.
Nothing about the weekly report's own text changed; this only teaches the page
what a table and a site link are, so the next ticket can turn the report into
a table of linked tickets. Lines with `|` but no separator line still show as
plain text, and `//` or `javascript:` addresses are never turned into links.
