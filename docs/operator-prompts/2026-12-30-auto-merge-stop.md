## 2026-12-30: Why auto-merge stopped on December 29

Short answers are followed by what was asked, in brackets.

1. > Find out why Spirality's auto-merge stopped on December 29 at 1:25 PM, and whether it's safe to resume.

   Led to: the cause, and the answer that it was safe to resume. The relay merged [PR #744](https://github.com/mentor24-maker/spirality/pull/744) for [SP-862](http://mac-mini.local:4180/t/SP-862), "Run the audit in the background with limits and a lock", and the review lane restarted the tracker for that change in the same few seconds. The relay's next write was refused, and auto-merge turns itself off when a step cannot be verified.

2. > yes

   [To: "Want me to file a Spirality ticket for that retry fix?"]

   Led to: [SP-885](http://mac-mini.local:4180/t/SP-885), filed as "Retry tracker calls refused during a restart so auto-merge stays on" and now titled "Keep auto-merge on through a normal tracker restart". The thread also found that the stop on December 24 looks like the same problem.

3. > done. /close-check

   Led to: auto-merge confirmed on, SP-885 confirmed Queued on his "go", and this log reported missing. He had turned auto-merge back on at 10:08 AM MT with "resume auto-merging" on [SP-372](http://mac-mini.local:4180/t/SP-372). The thread missed that, told him it was still off, and he posted the phrase again at 11:14 AM.

4. > yes

   [To: "Want me to log this thread's prompts and open that public pull request?"]

   Led to: this file ([SP-887](http://mac-mini.local:4180/t/SP-887)).
