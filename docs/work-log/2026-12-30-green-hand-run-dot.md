## 2026-12-30 — Change red alert dot to green for hand-run sessions

A red dot on a task means it is stuck. Often, though, nothing was broken: the task was only waiting for Dane to start a live Claude session. Those tasks now carry a green dot, on the Console, Lanes, the List and the Console's "+N More" list. Every other stuck task keeps its red dot, and a stuck row on the List stays pink.

Clicking a green dot opens a small window with what the task is, why it waits, and a prompt to paste into Claude, with an icon that copies it. The window says "Prompt copied", or "Prompt not copied" if the browser refused. Clicking anywhere else on the tile still opens the task.

A "+N" that hides several stuck tasks is green only when all of them are waiting for a live session; one red task keeps it red. The hover popup and the words read aloud also say "needs a hand-run session", so nobody has to tell the two colors apart.

What counts as stuck did not change. SP-846, which gives the red dot a window of its own, can reuse this one.

Review sent two things back, both fixed. On the Console and Lanes the dot sits inside a link, so it cannot be a button; the focused tile now opens the same window when P is pressed, and the hover popup and spoken label say so. And the prompt's line "No loop will pick it up" is now only for a task that is free for a hand-run session alone. For the other cases (a quiet Rework, or a Building task whose first session may still be working), the prompt tells the session to first check that nobody else is working on it.
