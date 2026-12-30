## 2026-12-28: Why PIC-55 was stuck, and making room on the MacBook

PIC- tickets are Spiral Pictures' and CAS- tickets are Phoebe's. "The upload" is the job putting Dane's project videos on the Spiral Pictures site ([PIC-75](http://mac-mini.local:4180/t/PIC-75)). "cc-phoebe" is the Claude Code session in Phoebe's repository. A snapshot is a restore point Time Machine keeps on the Mac itself, which holds on to the space of deleted files. Short answers are followed by what was asked, in brackets.

1. > /why-stuck PIC-55

   Led to: the finding that [PIC-55](http://mac-mini.local:4180/t/PIC-55), "Find people in the full videos that are only in iCloud", was waiting for the upload to finish, and that the MacBook would probably run out of space first.

2. > yes, add the note and make the list

   Led to: a note on PIC-55 with where it stood, and a list of what filled the MacBook. Nothing was deleted.

3. > yes, delete the three AI models

   Led to: three local AI models deleted from the MacBook.

4. > yes, delete the local snapshots

   Led to: the older local snapshots deleted. Free space went from about 28 GB to about 108 GB, counting the models.

5. > 80GB! That's huge! What was that last big chunk again?

   Led to: an explanation of local snapshots, and why the space would partly fill again.

6. > check the free space again

   Led to: a check. Nothing was changed.

7. > check if the upload is stuck

   Led to: the finding that it was slowly downloading one very large video, not stuck.

8. > check the upload and free space again

   Led to: a check, and the advice to leave it overnight.

9. > check the upload and free space again

   [The next morning, December 29.]

   Led to: the finding that the upload had stopped itself for lack of space, with 31 videos left.

10. > yes, delete the snapshots and restart the upload

    Led to: the snapshots deleted. There was still too little room, so more had to go first.

11. > yes, delete the unused Docker images

    Led to: 27 Docker images no container was using deleted.

12. > yes, delete the 9:58 AM snapshot

    Led to: that snapshot deleted, and the upload running again.

13. > Can we manage the Time Machine backups to occur less frequently and at times of the day that don't cause so much conflict?

    Led to: the steps for switching Time Machine from hourly to daily.

14. > Let's use this as another Phoebe training exercise. You know the drill, I believe.

    Led to: a training case written in the Phoebe Workshop document with cc-phoebe: Phoebe watching the MacBook's disk, and clearing it when Dane presses a card.

15. > yes, I approve all three

    [To: the corrected list of abilities, a background job on the MacBook that may delete only from a fixed list after a card is pressed, and texts when space is low.]

    Led to: CAS-402 to CAS-409, filed by cc-phoebe.

16. > done, it's set to daily now

    Led to: the daily setting confirmed on the MacBook.

17. > check the snapshots and free space again

    Led to: the finding that local snapshots had stopped being hourly too, and that two from the morning were left.

18. > yes

    [To: delete those two local snapshots?]

    Led to: both deleted, which freed only about 1.4 GB.

19. > Point me to the remain videos. Maybe there are some that I don't even want to upload.

    Led to: a private page on the MacBook listing the videos left, with their sizes.

20. > hide the [removed: private details] video

    Led to: that video hidden on the site, so the upload would skip it.

21. > Let's just hold back the largest 10 files, counting [removed: private details]. I have no urgent need for any of these files to be up there now, so we don't need to struggle to squeeze them all in. Let's just get this done.

    Led to: the ten largest held back.

22. > Hold back all of them. We don't need them. I really just want to get this process finished.

    Led to: the upload ended for good, with 488 videos playing and 23 held back.

23. > yes, stop the script and put the stills back

    Led to: the restart script stopped, and the 23 still pictures back on the site. A standing note tells later sessions not to restart the upload unasked.

24. > check the free space again

    Led to: a check. 17.7 GB was free.

25. > I want to start an Apollo mission to optimize all storage usage among the mini, macbook, and external drives to ensure maximum available space on the mini. I believe that much or all of the data on Main Backup and Free Agent is redundant and can now be nuked. It's time to start offloading data to those drives. I'm going to hand this over to a new agent as a fresh project. Please create a handoff file to provide any pertinent information.

    Led to: a private handoff file on the MacBook for a new session. Saved file lists showed that most of Main Backup had no copy on any other list, so the handoff says not to erase it.

26. > Let's get back to PIC-55, which started all this. It's been stalled in Queued for two days now.

    Led to: the search run on the 65 videos already on the Mac in full, and an offer to make room for the rest.

27. > yes, remove the Zoom downloads and start the search

    Led to: about 62 GB of downloaded Zoom recordings removed from the MacBook, with the recordings kept in iCloud, and the search started on the other 662 videos.

28. > check PIC-55 and the free space again

    Led to: a check. 129 of 728 videos were searched.

29. > check PIC-55 and the free space again

    Led to: the finding that all 728 were searched, with 222 sure names and 69 possible ones, and three choices for what to do with them.

30. > yes

    [To: add the sure names to the site and send the possible ones to Check guesses?]

    Led to: 220 sure names added on 193 videos and 67 questions put in Check guesses. The other four were for videos that had moved to another account.

31. > A

    [To: stop here and close PIC-55, rather than search the other iCloud-only videos?]

    Led to: PIC-55 closed as done. The other 1,894 iCloud-only videos were not searched, by this decision.

32. > /close-check

    Led to: the finding that everything was finished or tracked except this log.

33. > yes

    [To: write this thread's prompt log and open a pull request for it in Spirality?]

    Led to: this file.
