## 2026-12-30 — Order In review and Building tiles oldest nearest the exit

On the Console, the In review and Building stages drew their tiles in a muddled order. When every task was fairly new, the oldest took the top row first and the newest got pushed to the bottom, right next to the exit. It looked as if the newest had waited longest.

Now both stages read from newest to oldest and end at the exit. In review reads left to right along each row, top row first, and the oldest sits at the bottom right. Building reads down each column, left column first, and the oldest sits at the bottom of the right-hand column. A task still drifts toward the exit as it waits. When a row or column is full, the oldest tasks move on, never the newest. When there are too many tasks, the "+N More" tile moves to the top left and holds the newest. Tasks with the same age, or no readable time, are placed by ticket id, so the picture never depends on the order the tracker returns them in.

New tests cover 1 to 12 tasks in several mixes of ages, in any arrival order, for both stages.

**Review send-back fix.** Review found that while the Build or Review lane runs, and the tiles slide toward the exit, a newer tile could slide past an older one sitting in a different row or column. Each row and column was being spaced out on its own. The slide now keeps one newest-to-oldest order across the whole stage, at the start, part way and at the end, and a new test checks all three moments for 1 to 12 tasks in both stages.

**Second review send-back fix.** The pipeline video draws the same stages, but gives each task's time as a number of milliseconds rather than as date text. The new ordering could not read a number, so it treated every task as having no time and sorted them by ticket id, putting the oldest in the middle. Both the ordering and the slide now read either form through one small shared helper, and a new test checks that numbers and date text place tasks identically, including when a stage overflows into "+N More".
