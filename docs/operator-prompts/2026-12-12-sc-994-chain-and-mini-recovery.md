## 2026-12-12: Why SC-994 to SC-996 were not moving, and bringing the Mini back

1. > Are SC-994-996 hung up, or just waiting on something?

   Led to: a diagnosis, no change. The three were a correct chain (SC-996 waits on SC-995 and SC-994, SC-994 on SC-993), and SC-993 had Dane's "merge" from 8:27 AM unacted on, because the Mini's desktop session had ended at about 2:30 AM and every lane and relay on every project had stopped. The restart was handed to Dane as one `ssh -t ... sudo shutdown -r now` line ([docs/MINI_CRASHES.md](../MINI_CRASHES.md)).

2. > done, it's restarted

   Led to: a check that every lane was back. PR #1176 (StarCaster) merged at 9:09 AM and SC-994 went to Building; SC-993 to SC-996 were all Live by 2026-12-13.

3. > set up the outside check-in

   Led to: the steps for Dane (a Healthchecks.io check with a 10-minute period and 10-minute grace, its ping address in Doppler `spirality` / `dev` as `CHECKIN_URL`), since both are a browser sign-in and a secret value. Not done yet.

4. > /close-check

   Led to: finding that the Mini had rebooted again at 9:29 PM on 2026-12-12 and that Normie's review lane had not come back.

5. > yes, ticket the check-in
   > the ssh command is running now.

   Led to: [SP-585](http://mac-mini.local:4180/t/SP-585), "Nothing tells Dane when the Mini's lanes stop: turn on the outside check-in by putting CHECKIN_URL in Doppler". The restart command he ran did not help Normie's review lane.

6. > Connection to mac-mini.local closed.

   Led to: the cause. The lane's lock named pid 919 from before the reboot, which was now Spirality's build lane, so Normie's old runner refused to start. The lock was removed after checking the pid's command, and the lane started a pass at 2:36 PM on 2026-12-13.

7. > Yes, I think i blew it last night when I did a hard reboot when I was prompted to do a restart. We're recovering from that.

   Led to: the advice to restart with Apple menu > Restart or the `ssh -t` line, never the power button first, now in [docs/MINI_CRASHES.md](../MINI_CRASHES.md).

8. > /doc-it

   Led to: [SP-586](http://mac-mini.local:4180/t/SP-586), "After a reboot an old loop copy's lane can refuse to start for good, because its lock names a process number now used by another job: write down the Dec 12 crash, the stale-lock repair and the thread's prompts", which adds the Dec 12 crash, the clean-restart rule and the stale-lock repair to [docs/MINI_CRASHES.md](../MINI_CRASHES.md), a work-log entry, and this file.
