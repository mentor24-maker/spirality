## 2026-12-29: the pipeline video and its button on Reporting

1. "I wanted to get a fast-motion view of the pipeline moving, and I started doing a screen capture recoring that I was going to speed up in video editing. But it just occurred to me that you could probably create that whole process, and not just a few hours worth, but the entire thing. Right?"

   Led to: a script on the MacBook, in no repository, that draws the tracker's
   whole history as a sped-up video of the Console, checked against the
   tracker's own numbers. Stage moves from before the tracker kept them are
   rebuilt from loop comments.

2. "open the video when it's done"

   Led to: the script opens each film when it is finished.

3. "That is absolutely incredible. I love it! What it needs is the Tasks by Day bar chart displayed in the  lower left corner, changing in unison. Then yes, I'm going to want to run this again."

   Led to: the Tasks by Day chart added to the film, and one command that makes
   a fresh film. A memory saved on how to run it.

4. "make a slow version of just one busy day - Yes
   Also, make a new full length where the tasks on the left are sorted by number of tickets from highest to lowest. So the positions of the projects can change, the order remains."

   Led to: a three-minute film of 2026-12-23, and a new full-length film with
   the projects ranked by ticket count, changing places as it plays.

5. "delete the two earlier full-length films"

   Led to: those two films deleted from the MacBook.

6. "yes, have the script clean up after itself"

   Led to: however a run ends, the script stops only its own browsers and
   removes only its own working files.

7. [pasted: another Claude thread's answer saying the "Keychain Not Found" boxes came from this thread's tests, and what to change]

   Led to: the test browsers stopped, and Chrome started with
   `--use-mock-keychain` from then on. The lesson is in
   [PIPELINE_VIDEO.md](../PIPELINE_VIDEO.md), "Lessons kept".

8. "Add all this to Phoebe's context so she knows I plan to use this video."

   Led to: a document about the films saved in Phoebe's Context. A check
   afterwards showed it did not reach her, because her limit was full.

9. "yes, file the ticket to raise her Context limit"

   Led to: CAS-413, "Raise Phoebe's Context limit from 20,000 to 40,000
   characters", Live. Checked on 2026-12-30: Phoebe is given the document in
   full.

10. "I want to set up the ability to trigger the fast-motion pipeline video from within the Spirality UX, in the Reporting section from an icon just to the right of the filter bar. The filter settings are passed into the script and factored into the result. /ticket-it questions? suggestions?"

    Led to: three choices put to him, each with a recommendation: how long a
    film is, where it goes, and who can make one.

11. "yes"

    Led to: the three recommendations taken (length set by the date range;
    played on the page with a Download button, the newest five kept; admins
    only for now). Filed as SP-877, "Make pipeline videos on the Mini by
    project, type and dates" ([#761](https://github.com/mentor24-maker/spirality/pull/761)),
    and SP-878, "Add pipeline video button beside the filter bar on Reporting"
    ([#768](https://github.com/mentor24-maker/spirality/pull/768)). Both Live.

12. "It appears that SP-878 is stuck at the end of a long chain:
    [pasted: the tracker's Why It Waits box, saying SP-878 waits on SP-873]
    But it seems like that's just because it's the last in a series of tasks that will all be touching the same common files, right? So if I want to fast-track it, it wouldn't break anything. It's just that this one gets to change those files before the others, right?"

    Led to: a yes, with the three changes that move a ticket to the front.

13. "yes"

    Led to: SP-878 no longer waits on SP-873 and is High; SP-881, "Add Chains
    to Lanes view", waits on SP-873 in its place. The steps are now in
    [LOOP_CONTRACT.md](../LOOP_CONTRACT.md), "Moving a ticket to the front".

14. "SP-791 has merged. How do I work this?"

    Led to: an answer only: SP-878 was still being built, and how the button
    would work.

15. "I don't see the video icon after multiple hard reloads."
    [screenshot: the Reporting page with no video icon]

    Led to: an answer only: SP-878 was in review, not merged yet.

16. "Works perfectly Let's make the icons larger — the same height as the filter bar. and increase the size of the counter and the font inside accordingly. Fasttrack that ticket."

    Led to: SP-894, "Make Reporting's video button as tall as the filter bar",
    filed straight to Queued at High.

17. "Does it use quota to generate those?"

    Led to: a no, checked in the code, now said in
    [PIPELINE_VIDEO.md](../PIPELINE_VIDEO.md), "How it stays safe on the Mini".

18. "/close-check"

    Led to: every ticket above checked live. The one thing left was this log.

19. "no need. /doc-it"

    Led to: this file and the two doc changes named above. "No need" declined
    adding the Reporting button to Phoebe's document.
