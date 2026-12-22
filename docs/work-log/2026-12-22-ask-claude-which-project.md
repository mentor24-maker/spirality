## 2026-12-22 — Ask Claude which project a new ticket belongs to

When Dane files a ticket into the wrong project, the Add Task box is meant to
ask "Did you mean project X?". Its old check only counted shared words, so a
short request like "Include Add Task bar in Tasks > Console" slipped into Reel
Spinner three times, and Reel Spinner's builder wasted a pass each time
skipping it.

Now the box first asks Claude. It is shown the request, the project it is
being filed into, and the newest forty ticket titles of every project the
person can see, which tell it what each project is about (the Console and Add
Task bar are Spirality's). Claude answers a project or "here". If Claude is
missing, slow (over 20 seconds), fails or names something unknown, the old word
check decides exactly as before. The box still only asks; it never blocks
filing. The tracker's log says which way each check was decided.
