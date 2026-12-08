## 2026-12-06: The Mini's crashes, and diagnostics that find slow stages without Dane noticing

[An earlier prompt of this thread, about where the bug hunts leave the platform, is not on record: its words are on no ticket.]

1. > I wonder if the Mini crashes have to do with all the data management I've been doing lately, which has put a load on the system. What do you think? Also, do you think we should develop some diagnostics to identify potential issues, like certain stagest taking too long, etc. The objective is to identify bugs or inefficiencies without me having to notice them physically.

   Led to: the session's answer that memory pressure is the likeliest cause of the crashes, with the data-migration drives still a suspect ([MINI_CRASHES.md](../MINI_CRASHES.md)), and an offer to file both tickets below.

2. > yes, file both tickets

   Led to: [SP-523](http://mac-mini.local:4180/t/SP-523), "Nothing records the Mini's memory, so a freeze leaves no picture of the minute before: log memory every minute and alarm on the bus when it runs low", and [SP-524](http://mac-mini.local:4180/t/SP-524), "Dane only finds slow stages and wasted passes by noticing them: post a weekly digest of the outliers on the bus". Intake sliced them further: [SP-525](http://mac-mini.local:4180/t/SP-525), "Alarm on the bus when the Mini's memory runs low" (in review as this was written), and [SP-526](http://mac-mini.local:4180/t/SP-526), "Add failed passes and Claude quota per ticket to the weekly digest" (queued, waiting on SP-524). SP-523 is Live ([PR #447](https://github.com/mentor24-maker/spirality/pull/447)); SP-524 is queued.

3. > /doc-it

   Led to: [SP-528](http://mac-mini.local:4180/t/SP-528), "The Mini crash page says the memory recorder still needs a ticket: point step 5 at SP-523 and log the thread that filed it", which is this file. Step 5 of [MINI_CRASHES.md](../MINI_CRASHES.md) already said "Built (SP-523)" by the time it was built, so only this log was added.
