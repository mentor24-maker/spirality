## 2026-12-27: A phone version of the whole site, and texts that link only to it

1. > I continue to get text messages linking to the desktop website. We need a new task or set of tasks to ensure that all of the whole site has a mobile friendly version, and that every link sent in a text can only go to the mobile version.

   Led to: the finding that the alarm text fix, [SP-806](http://mac-mini.local:4180/t/SP-806), went live at 9:25 PM that evening, after the last alarm text at 8:45 PM, and that the morning production SQL text still linked to the main site. Every page was measured at phone width. Six tickets, on one site that adapts to the screen rather than a second copy of it:
   - [SP-835](http://mac-mini.local:4180/t/SP-835), "Allow only phone page links in every text message"
   - [SP-836](http://mac-mini.local:4180/t/SP-836), "Fit the header and page width to phones on every page"
   - [SP-837](http://mac-mini.local:4180/t/SP-837), "Fit Task Details and Waiting on You to phones"
   - [SP-838](http://mac-mini.local:4180/t/SP-838), "Fit Console, List, Lanes, Search and Add Task to phones"
   - [SP-839](http://mac-mini.local:4180/t/SP-839), "Fit Projects, Topics, Users and Settings to phones"
   - [SP-840](http://mac-mini.local:4180/t/SP-840), "Fit Reporting and Docs to phones and check every page"

2. > yes, move SP-836 to the front

   [Answering whether SP-816 and SP-824 should wait for SP-836, rather than SP-836 waiting for about 25 tickets ahead of it.]

   Led to: SP-836 waiting only on SP-815, which was building, and [SP-816](http://mac-mini.local:4180/t/SP-816), "Mark hung-up tickets with a red dot on Console and Lanes", and [SP-824](http://mac-mini.local:4180/t/SP-824), "On Settings, list SQL I need to run in Supabase", waiting on SP-836.

3. > /doc-it

   Led to: this file, and [DOCTRINE 3.20](../DOCTRINE.md#320-when-a-fault-comes-back-in-a-new-place-guard-the-exit-not-the-place), "When a fault comes back in a new place, guard the exit, not the place".

4. > /close-check

   Led to: the finding, on December 28, that SP-835 and SP-836 were live, SP-837 to SP-840 were queued in order, and only this prompt was missing from the log.

5. > yes, add the prompts and open the pull request

   Led to: [SP-843](http://mac-mini.local:4180/t/SP-843), "Add the phone site thread's last prompts to the prompt log", which adds prompts 4 and 5 to this file.
