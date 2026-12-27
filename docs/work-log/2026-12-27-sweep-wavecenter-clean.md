## 2026-12-27 — Clear WaveCenter's finished work folders on the Mini every hour again

Spirality's hourly clean-up of finished work folders had been skipping
WaveCenter since December 20, only because WaveCenter runs its own lanes. That
was a scope choice, not a fault in the clean-up, so the skip is gone: WaveCenter
is swept like every other project, with its own time stamp and log file. The
rules for what is removed are unchanged, and installing, renaming, releases and
lane tokens are still refused for it.

A new alarm now watches the clean-up itself. After each sweep, Spirality's relay
reads when every project's clean-up last finished. If any project, Spirality
included, has gone more than a day without one (or has no record after its first
day, or was one the sweep had to skip), one message starting `ALARM:` goes on
Spirality's bus, which the door texts to Dane. It says which project, when it
was last cleared and why, at most once a day per project. A project paused on
the Settings page raises none, and a message that fails to post is said in the
relay log and tried again on the next wake.

Review fixes (round 2): the alarm now starts `ALARM: <project>:` so one project's alarm no longer holds back every project's automatic releases. A pause setting that could not be read no longer silences the alarm silently; it is said in the relay log every time. The alarm's time is saved and read back before it is posted, so a full disk cannot mean a text every ten minutes. A project that is healthy again forgets its first-seen time, and a project must still be behind two hours after it was first found behind before Dane is texted, so a Mini that was off for a day does not raise false alarms.

Second review round: a project that was paused for a long time no longer gets a false alarm the moment it is unpaused. A confirmed pause now wipes the "behind since" time, so the two-hour wait starts again after the unpause, and the project's own relay gets its chance to clean first.

Third review round: the pause is now asked about on every wake, before the "behind since" time is looked at, so a pause can never leave a young behind time that fires a false alarm right after the unpause. And an alarm that may have been saved but could not be confirmed (the post ran out of time, or its read-back failed) keeps its once-a-day mark, so Dane is not texted again every ten minutes; the relay log says it could not be confirmed.
