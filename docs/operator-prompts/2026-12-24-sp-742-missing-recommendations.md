## 2026-12-24: Cards that offer choices with no recommendation

1. > Investigate and fix why some of the Task Details panels still don't show me recommendations, like the attached.

   [Attached: a screenshot of SC-1161, "Make the unapplied SQL watcher detect drop-only files", with options A, B and C and none recommended.]

   Led to: the finding that the page could draw a recommendation but nothing made a card carry one, and that the page missed a strength digit written anywhere but the end of the option's line; and [SP-742](http://mac-mini.local:4180/t/SP-742), "Require a recommendation on every card that offers choices", filed and built by this session.

2. > yes, cut release-6 after SP-742 merges and move them all

   [Answering this session's question: "After SP-742 merges, do you want me to cut release-6 and move StarCaster, Phoebe, Reel Spinner, Normie, PressPlay, Upwork Blaster and Alphire UX onto it?"]

   Led to: release-6, cut at `e1ccd70` (the merge of pull request #640) on 2026-12-24, and those seven projects named onto it. Each project's relay was seen running on it by 3:08 AM MT.

3. > yes, file the ticket and open the pull request

   [Answering this session's question: "Want me to file that ticket and open the pull request for the two doc edits?"]

   Led to: [SP-745](http://mac-mini.local:4180/t/SP-745), "Record the move to release-6 in the docs", which adds prompts 2 and 3 here and the move to [INTEGRATION.md](../INTEGRATION.md).
