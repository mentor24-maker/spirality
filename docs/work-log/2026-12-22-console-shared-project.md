## 2026-12-22 — Make the Console use the same header that Board and List do

The Console already drew the same title row and filter bar as Board and List, but its Project choice was its own: pick a project on Board, switch to Console, and it fell back to All Projects. Now the Console reads the project the tracker remembers and saves a pick there, so the project you choose holds across Board, List and Console, and the project name in the header follows.
