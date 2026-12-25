## 2026-12-25 — Fix Add Task form still has issues

Two small repairs to the Add Task box's memory of which project you picked. The code that remembers the pick moved into the Add Task drawing file, where the project's own layout test says it belongs. The route now forgets a stale pick right after it clears the page message, in the place the message test expects. And on the Console, switching the Console's own project now drops any pick made in the box, so an abandoned pick no longer comes back later.
