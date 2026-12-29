## 2026-12-28: The /audit command, the first audit and the monthly routine

1. > We have done a few 'bug hunts' on different projects which have been very useful, I believe. I think we are producing very clean, well-integrated code (though I can't say that from direct observation of the code — only my experience with the UX and validation from different agents.
   >
   > Anyway, I want to formalize that process into a routine that runs at optimal intervals. Up until now, I have prompted you on an ad hoc basis each time. Let's do a deep dive into the best practices for addressing:
   >
   > - Usability issues
   > - Security vulnerabilities
   > - Inefficiences in the code
   > - Redundancies
   > - Inconsistencies
   > - Etc.
   >
   > I'm sure all this has been worked out many times, so let's distill the best of the best and design a routine/skill that we can run on a routine or ad hoc basis. Make it so I can assign an effort level. It should generate a report at the end.
   >
   > What I expect would be to have routine one run once a month, and a more intense one that I run ad hoc after a period of intense development.

   Led to: a new command on the MacBook, first named `/bug-hunt`, with three levels (light, standard, deep) and eight lenses. Two questions were put to Dane, answered in prompt 7: whether the routine covers Spirality, and how the monthly run starts.

2. > run the first standard hunt on PressPlay

   Led to: the first standard audit of PressPlay. Its report is [PP-117](http://mac-mini.local:4180/t/PP-117), "Read the December 2026 standard audit report for PressPlay". The findings stay in the tracker.

3. > The eight lenses match the specific words I gave you about 50%. Is this like a 'best practices' list that I just happen to match well? Or is this list derived largely from my prompt?

   Led to: the answer that the list came largely from the prompt. Each report now counts what every lens raised and kept, so a lens that finds nothing can be merged or dropped.

4. > It just occurred to me that we have four PP tickets still iin flight, and we should probably finish them up before completing the audit. (maybe that is a better name than bug hunt.) I have fast-tracked those tasks in a different thread.

   Led to: the audit waiting for those tickets, then checking the new code too. The command became `/audit`, and it now looks for work in flight and recommends letting it land first.

5. > /model opus

   Led to: the session switched to Opus 5.6. Nothing else.

6. > file the seven findings that score 5 or more

   Led to: [PP-118](http://mac-mini.local:4180/t/PP-118) to [PP-124](http://mac-mini.local:4180/t/PP-124) in PressPlay's queue, all Live by 2026-12-29. The command now recommends filing findings that score 5 or more.

7. > yes to both, file the monthly audit tickets

   Led to: two decisions, that Spirality is audited too (only what changed, inside the 25 percent cap) and that each project gets a monthly card to answer. Four tickets: [SP-848](http://mac-mini.local:4180/t/SP-848), "Allow a monthly audit of Spirality in engineering rule 9" (#733, which changed rule 9 in [CLAUDE.md](../../CLAUDE.md)); [SP-849](http://mac-mini.local:4180/t/SP-849), "Copy the /audit command into the Spirality repository"; [SP-850](http://mac-mini.local:4180/t/SP-850), "Run a project's audit on the Mini at a chosen level", since split, with [SP-862](http://mac-mini.local:4180/t/SP-862), "Run the audit in the background with limits and a lock", and [SP-855](http://mac-mini.local:4180/t/SP-855), "File tickets for the audit findings Dane picks", still to come on 2026-12-29; and [SP-851](http://mac-mini.local:4180/t/SP-851), "Ask Dane each month whether to audit each project", queued behind them.

8. > go on SP-849, copy the audit command over

   Led to: #734, "Copy the /audit command into the Spirality repository", and the current `/my-move` installed on the MacBook, where it was out of date.

9. > /close-check

   Led to: the finding that only this log was missing, and a saved memory of the audit routine.

10. > /doc-it

    Led to: [SP-867](http://mac-mini.local:4180/t/SP-867), "Log the audit thread's prompts and the command copy rule", which adds this file and a rule in [commands/README.md](../../commands/README.md).
