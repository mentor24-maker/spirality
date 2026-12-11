## 2026-12-08: The tracker answered 502, and the Mini's desktop session had ended

1. > the tracker answered 502.

   Led to: a diagnosis, no change. The tracker itself was answering on the network; only https://spirality.alphire.agency answered 502. At 6:52 AM MT the Mini's WindowServer had hung and macOS had ended the desktop session, as on 2026-12-01, so Tailscale and every loop lane had stopped while the tracker, a system service since [SP-491](http://mac-mini.local:4180/t/SP-491), "Run the tracker and its nightly backup as system services that start at boot", kept running. The session also found that the command from [SP-492](http://mac-mini.local:4180/t/SP-492), "Run Spirality's own Tailscale as a system service that starts at boot", had never been run on the Mini. Written up in [docs/MINI_CRASHES.md](../MINI_CRASHES.md#when-the-desktop-session-ends-and-the-mini-keeps-running).

2. > I was only getting a black screen through screenshare so I restarted it, and now it won't let me login to screenshare.

   Led to: the finding that the Mini had not restarted (up two days), and that Screen Sharing had accepted his password but had nothing to show. The session's own try at a restart was refused by its permission check, so Dane restarted the Mini himself with `ssh -t mac-mini.local sudo shutdown -r now` from the MacBook; it booted at 8:42 AM and logged him in by itself. The steps are in the same section of [docs/MINI_CRASHES.md](../MINI_CRASHES.md#when-the-desktop-session-ends-and-the-mini-keeps-running).

3. > it's back up, check everything

   Led to: a check of the tracker, the public address, Tailscale and every project's lanes. All were back except WaveCenter's review lane, whose launch file had been overwritten on 2026-12-06. Two things were left open: StarCaster's and WaveCenter's lanes were on the Mini's own Claude sign-in (StarCaster's is [SP-554](http://mac-mini.local:4180/t/SP-554), "Read the lanes' Claude sign-in from Spirality's folder so StarCaster's lanes can use it", merged later that day), and Tailscale was still a desktop-session job.

4. > go

   Led to: Nothing yet from the session: its permission check refused the repair of WaveCenter's launch file a second time, so the repair was handed to Dane as one `ssh` line.

5. > [pasted: the MacBook Terminal's output from that line, ending `com.wavecenter.loop-review.plist: OK` and `LOADED`]

   Led to: WaveCenter's review lane loaded at 9:51 AM and started its first pass at 10:02 AM, read back on the Mini. It had been down since 6:52 AM.

6. > Suddenly nothing I copy here on the macbook can be pasted into terminal on the mini.

   Led to: the suggestion to quit Screen Sharing, connect again and check Edit > Use Shared Clipboard (a Screen Sharing window left open through the restart), and the Tailscale command rewritten to run from the MacBook's Terminal over `ssh -t`, so it needed no clipboard.

7. > paste works now, ran the tailscale command, check it

   Led to: a read-back on the Mini: `com.spirality.tailscaled` running as a system service since 10:49 AM, the desktop-session copy gone, the public address answering. The command SP-492 was waiting on is done.

8. > /doc-it

   Led to: [SP-566](http://mac-mini.local:4180/t/SP-566), "A desktop crash on the Mini has no written recovery steps: record the December 8 crash, the launch file a look-up command overwrote, and the thread's prompts". Looking for where the damaged launch file came from, the session found that Spirality's own review lane had overwritten it with `plutil -extract` while reviewing [SP-513](http://mac-mini.local:4180/t/SP-513), "Tell Dane which background jobs did not come back after the Mini restarts", and that the after-restart check that ticket built leaves out a job it cannot read. Written into [docs/MINI_CRASHES.md](../MINI_CRASHES.md#when-the-desktop-session-ends-and-the-mini-keeps-running) (the new section), [docs/DOCTRINE.md](../DOCTRINE.md) (rule 6.27), [docs/WATCHDOGS.md](../WATCHDOGS.md#jobs-that-did-not-come-back-after-a-restart-sp-513), and one pointer each in [docs/TRACKER_MVP.md](../TRACKER_MVP.md) and [docs/LOOP_ENGINEERING.md](../LOOP_ENGINEERING.md). No ticket is filed yet for the check's gap or for a guard against the overwriting command.

9. > yes, file both tickets

   Led to: [SP-572](http://mac-mini.local:4180/t/SP-572), "The after-restart check says "all jobs back" while a lane with a damaged launch file is not loaded: name every job whose launch file it cannot read", and [SP-571](http://mac-mini.local:4180/t/SP-571), "A lane can overwrite a launch file with a command meant only to read it: refuse plutil -extract and -convert that write in place".
