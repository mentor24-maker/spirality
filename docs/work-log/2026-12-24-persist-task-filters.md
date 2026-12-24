## 2026-12-24 — Keep Task Filters After a Refresh

Before this, setting Type, Started By, How It Ended or Topic above the Tasks
tables and then refreshing the page put every one back to Any. The page now
remembers those choices in the browser itself, so a refresh shows them as you
left them and the list is still narrowed. List, Lanes and Console share the
same memory, so a choice made on one shows on the others, and setting a picker
back to Any is remembered too.

A remembered choice that the project no longer offers (a topic from another
project, say) quietly falls back to Any. If the browser has its storage turned
off, nothing breaks; the filters just are not remembered. The shared helper
holds no page's name: each page says which key to use. The other pages' filters
come in the next ticket.

Review found one gap: in a browser with storage switched off, picking a filter
did nothing, because the page re-read the empty storage on every redraw and
threw the pick away. The page now reads storage only the first time it draws
after a load; after that it keeps the picks in memory, so they survive the
redraw even when nothing can be saved.
