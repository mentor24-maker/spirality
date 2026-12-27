## 2026-12-27: Console tile background colors

1. > Why do some of the tiles continue to show up with non-greyscale background colors?

   [With a screenshot of the Console, a color picker open over a pink tile.]

   Led to: the finding that those tiles showed their feature tag's color, which [SP-766](http://mac-mini.local:4180/t/SP-766), "Color coding task tiles", had kept on purpose for tickets never sent back to Rework. Three options were offered; making every tile background white or grey was recommended.

2. > yes, file the ticket for white or grey tile backgrounds. To be clear, we now have the color of the stage represented in the ribbon on the bottom, so using it in the body is redundant.

   Led to: [SP-794](http://mac-mini.local:4180/t/SP-794), "Make every Console tile background white or grey", with his words quoted and a note that the color going away is the feature color, not the stage color.

3. > yes, make the Lanes tiles white too

   [Answering this session's note that the Lanes view shares the same style rule.]

   Led to: SP-794's spec changed to make every Lanes tile white. Intake had already written it to leave Lanes as it was, and he had replied "go" to that version, so the queued spec was corrected and a comment on the ticket says so.

4. > can I close this thread?

   Led to: the finding that SP-794 was in `Queued` with both decisions recorded, and that only this log was missing.

5. > yes, write the prompt log and open the pull request

   Led to: [SP-796](http://mac-mini.local:4180/t/SP-796), "Add the Console tile colors thread's prompts to the prompt log", which adds this file.
