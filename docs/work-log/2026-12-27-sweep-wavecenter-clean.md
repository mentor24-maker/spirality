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
