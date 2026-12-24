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

A second review found a different gap: a remembered Topic was put into the
picker after it was drawn, so the page's minute-by-minute refresh thought
someone was mid-pick and stopped refreshing the Tasks views. The remembered
Topic is now drawn as the picker's chosen option, the way the other filters
are. The page also now saves only when you make a pick (or a remembered choice
is dropped), so a quiet redraw can no longer overwrite a pick made in another
tab, and an answer with no filter list no longer wipes what was remembered.
