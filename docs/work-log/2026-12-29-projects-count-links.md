## 2026-12-29 — Link Projects table task counts to matching filters on Tasks

The Projects table's Open Tickets and Completed Tasks numbers are now links. Click one and the project's List opens showing exactly the tasks that number counted.

To make that possible the Tasks page gained a **Show** picker in its filter bar: Any, Open (everything but Live) and, on one project's List, Completed (the finished tasks in Live). The choice is kept in the page address (`?show=open`, `?show=completed`), so a shared link, a reload and the Back button all keep it.

"Completed" means exactly what the Projects table counts: a Live task that finished, with no ending recorded counting too, and Won't Do, Duplicate, Test and noticeboards left out. The server marks each Live ticket as finished or not using that same rule, so the page never works it out a second way. Coming from one of the links also resets the Type, Started By and How It Ended picks to Any, so an old pick cannot make the list disagree with the number you clicked.
