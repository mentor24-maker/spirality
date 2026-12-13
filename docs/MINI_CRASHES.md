# Why the Mini froze three times (SP-511)

The Mini restarted itself on its own at these times (Mountain time, from
`last reboot`):

| When | Report |
|---|---|
| Thu Nov 26, 8:14 AM (and an earlier restart at 7:55 AM) | none kept on the Mini now |
| Wed Dec 2, 8:05 PM | `/Library/Logs/DiagnosticReports/panic-full-2026-12-02-200651.0002.panic` |
| Sun Dec 6, 7:37 AM | `/Library/Logs/DiagnosticReports/panic-full-2026-12-06-073743.0002.panic` |

This page says what the two reports on the Mini hold, what they do not hold,
and what to do about it. Read the **verdict** first.

A different failure, where the Mini keeps running but Dane's desktop session
ends and every loop lane stops with it, is the last section:
[When the desktop session ends and the Mini keeps running](#when-the-desktop-session-ends-and-the-mini-keeps-running).

## What each report says

Both reports are the same kind: a **watchdog panic**. A small program,
`watchdogd`, must tell the kernel "still alive" every few seconds. When it
cannot for about 90 seconds, the kernel assumes the whole machine is stuck
and restarts it on purpose. That makes the report a record of *that the
machine was frozen*, not of *what froze it*.

**Dec 2, 8:06 PM** (boot session `E780D801-…`):

- Panic line, quoted: `watchdog timeout: no checkins from watchdogd in 93
  seconds (9160 total checkins since monitoring last enabled)`
- Panicked thread: `Panicked thread: 0xfffffe34d56f1de0 … tid: 2035`, in
  `Panicked task … 644 threads: pid 0: kernel_task`.
- What it was waiting on: nothing. This thread is the watchdog's own timer
  firing. The only kernel extensions in its backtrace are
  `com.apple.driver.AppleARMWatchdogTimer` and
  `com.apple.driver.AppleInterruptControllerV3`, the parts that raise the
  alarm.

**Dec 6, 7:37 AM** (boot session `E5D8C484-…`):

- Panic line, quoted: `watchdog timeout: no checkins from watchdogd in 91
  seconds (30052 total checkins since monitoring last enabled)`
- Panicked thread: `Panicked thread: 0xfffffe1e45aba228 … tid: 2019`, in
  `Panicked task … 622 threads: pid 0: kernel_task`.
- What it was waiting on: the same. Same two kernel extensions, same shape of
  backtrace.

**What the two reports share besides the alarm.** Each has this line, word for
word apart from the first number: `Compressor Info: 48% of compressed pages
limit (OK) and 100% of segments limit (BAD) with 44 swapfiles and OK swap
space` (Dec 2) and `49% … 100% of segments limit (BAD) with 44 swapfiles`
(Dec 6). The compressor is the part of macOS that squeezes memory when the
16 GB are short. "100% of segments limit (BAD)" means it had run out of its
working slots, with 44 swap files in play. Neither report has a USB driver,
a disk driver or a named user process in its panicked thread's backtrace (the
processes the reports do name are in the next section).

## What the snapshot inside each report shows

Each `panic-full` file is two parts: the panic text above, and a JSON
snapshot of the whole machine at the moment of the panic (`memoryStatus` and
`processByPid`: every process and every thread's state). Read with
`python3 -I` and `json.loads` on everything after the first line. Pages are
16 KB each.

| | Dec 2, 8:06 PM | Dec 6, 7:37 AM |
|---|---|---|
| `memoryPages.free` | 906 pages (about 14 MB of 16 GB) | 906 pages (about 14 MB) |
| `memoryPages.wired` | 139373 (about 2.1 GB) | 126831 (about 1.9 GB) |
| `memoryPressureDetails.pagesWanted` | 3094 | 3094 |
| `memoryPressureDetails.pagesReclaimed` | 55 | 1596 |
| `compressorSize` | 515191 pages | 528577 pages |
| `"memoryPressure"` | `false` | `false` |
| Processes / threads | 463 / about 2,750 | 405 / about 2,290 |
| Biggest user process | `com.apple.Virtualization.VirtualMachine`, 5.98 GB (Colima's VM) | the same, 6.02 GB |
| Next biggest | `node` 1.42 GB, `node` 1.07 GB | `VTDecoderXPCService` 2.31 GB, `node` 1.24 GB |
| `watchdogd` (pid 129) threads | 3, all `TH_WAIT` | 3, all `TH_WAIT` |
| `limactl` threads in `TH_UNINT` | 0 | 3 (2 + 1, across its two processes) |
| `com.apple.fskit.exfat` present | yes | yes |

What that says, in plain words:

- **Memory was nearly all gone both times.** Free memory was 906 pages (about
  14 MB) in both reports, with the system asking for 3094 more and getting back
  55 pages (Dec 2) and 1,596 pages (Dec 6). The identical 906 and 3094 are
  suspicious in themselves: they look like the floor the kernel holds at, so
  they show the machine was at its limit, not how far past it. The compressor
  held about 515,000 to 529,000 pages in both.
- **The `"memoryPressure": false` flag does not contradict that.** It is
  macOS's own summary flag, and it was off in both reports even with 14 MB
  free and a compressor at its segment limit. This session cannot say from the
  reports why it is off; the likeliest reading is that it is a coarse
  yes/no that had not tripped yet, or that the snapshot was taken after the
  freeze began. Treat it as unclear, not as a clean bill.
- **Colima's virtual machine is the single biggest user process**, about 6 GB
  each time, which is the 6 GB the Colima plist asks for. Everything else is
  `node` (the loops, the tracker) at 0.3 to 1.4 GB each.
- **`watchdogd` itself was not stuck in a disk wait.** Its threads were all in
  a plain wait (`TH_WAIT`), not `TH_UNINT` (uninterruptible wait, the state a
  hung disk read sits in). So it was not blocked on I/O of its own; it was
  not being run, which fits a machine that was starved or stalled.
- **About 700 threads were in `TH_UNINT` both times** (712 and 696), but 624
  and 602 of them belong to `kernel_task`, whose threads sit in that state as
  a matter of course (they are idle kernel workers), so the count is not by
  itself a sign of a hung disk. The user processes in `TH_UNINT` were few:
  Colima's VM (4 threads on Dec 2, 2 on Dec 6), `limactl` (3 threads on Dec 6),
  `WindowServer` and Chrome (2 each, Dec 6). On Dec 2 `kernel_task`'s wait info
  names two threads blocked on kernel mutexes (thread 83410527 on one owned by
  thread 76235343, and thread 83410577 on one owned by 83410527); the report
  does not say which drivers those threads belong to.
- **The exFAT drive was mounted both times.** `com.apple.fskit.exfat` and
  `fskitd` are present on Dec 2 and on Dec 6, so the drive was plugged in on
  Dec 6 although no copy was running. That keeps it a suspect. None of its
  threads were in `TH_UNINT` in the snapshot (`fskit.exfat` was in `TH_WAIT`),
  so the reports do not show it hung at the moment of the panic.

## The verdict

1. **The reports do not name the cause.** Neither panicked thread's backtrace
   reaches a USB driver, a disk driver or a user process, and no process in the
   snapshot was caught in a disk wait that explains a 90-second freeze.
   Anyone who says the reports prove the USB drive caused it is guessing.
2. **The one fault that both reports show is memory pressure.** The
   memory compressor was at its segment limit (marked BAD) both times, free
   memory was about 14 MB of 16 GB both times, and Colima's 6 GB virtual
   machine was the biggest process both times (see the snapshot section). A Mac
   in that state can stop answering for a long time, long enough for
   `watchdogd` to miss its check-ins. How sure: **medium**. It is in both
   reports, in the panic text and in the snapshot, and the other signs fit it (the Mini runs 21 lanes, Colima with 18
   containers on a 6 GB virtual machine, and Claude sessions on 16 GB), but a
   full compressor is also what a machine looks like when something else has
   stalled it, so it is a strong lead, not proof.
3. **The USB drives are a suspect, not a convicted cause.** Evidence for: on
   Dec 5 around 8 PM a read of one damaged file on an exFAT USB drive sat in
   uninterruptible disk wait for over 20 minutes and a plain `ls` on that drive
   took 74 seconds (from the ticket; this session did not see it). Dec 2 had a
   long USB-to-USB copy running. Evidence against: the Dec 6 crash happened
   with no copy running, and the Dec 5 stall did not panic. The two drives
   plugged in now are `disk4` ("Sofia and Sasha", 500 GB, HFS+) and `disk5`
   ("Backup", 4 TB, partition type Microsoft Basic Data, which `diskutil` shows and which `com.apple.fskit.exfat` in the reports says is exFAT); `diskutil info` says
   `SMART Status: Not Supported` for both, because USB bridges hide it, so the
   drives' health cannot be read from the Mini. How sure that the USB drives
   alone caused the crashes: **low**.
4. **The logs could not settle it.** The `log show` window for the minutes
   before each crash returned nothing from those minutes on the Mini (the
   unified log holds no entries for the crash windows after the restarts), so
   there is no USB disconnect or disk-error line to quote either way.
5. **Not covered:** the Nov 26 restart. No report for it is on the Mini, so
   nothing here says it was the same kind of panic.

**Plainly: the likeliest single story is memory pressure that makes the
machine unresponsive, possibly started or made worse by a USB drive retrying
a bad read.** Two reports cannot prove it. The plan below is built to turn
the guess into evidence at the next crash while lowering the risk now.

## The protection plan

Each step says who does it. "A session" means an agent session can do it on
the Mini; "Dane's decision" means it costs money, needs hands on hardware, or
is his call.

| # | Step | Who |
|---|---|---|
| 1 | **Keep the drives unplugged unless they are in use.** The 4 TB drive and the 500 GB one are only needed for the migration, which has finished. An unplugged drive cannot stall the Mini. | Dane's decision (hands on hardware) |
| 2 | **Stop reading the damaged file** on the exFAT drive. Copy what is wanted from it with a tool that gives up on a bad read (`ddrescue`, with a time limit), never a plain `cp` or Finder copy. | A session, once Dane says which drive's files matter |
| 3 | **Check the drives' health on another Mac** with the drive's own tool or a direct (not bridge) connection, since the Mini's USB bridge hides SMART. Retire a drive that reports reallocated or pending sectors. | Dane's decision |
| 4 | **If a drive stays plugged in, use a powered hub** and a different port from any other busy device. A bus-powered 4 TB drive that browns out looks exactly like a hung disk. | Dane's decision (it costs money) |
| 5 | **Record what is happening when it freezes.** Add a small job that every minute writes `memory_pressure`, `vm_stat`, `sysctl vm.swapusage`, the biggest memory users and the list of processes in disk wait (state `U`) to a log, keeping the last day. The next crash then comes with a picture of the minute before it. **Built (SP-523):** the memory recorder, `scripts/memory_recorder.sh`, run every 60 seconds by its own launchd job (`com.spirality.memory-recorder`, installed with the tracker). It writes one block a minute to `~/loop-logs/spirality-memory-readings.txt` (each block headed by the Mountain time and the uptime), keeps about the last day (1,440 blocks, never more than 20 MB), and flushes each block to disk before it exits. To read the minutes before a crash, after the Mini is back: `tail -n 400 ~/loop-logs/spirality-memory-readings.txt`. **Built (SP-525):** the low-memory alarm. The heartbeat prints a `memory:` line every relay wake and posts a warning below 20% available memory and an `ALARM:` below 10% (both set on the Settings page, under Memory); see `docs/WATCHDOGS.md`. | Done |
| 6 | **Look at memory.** The 21 lanes, Colima's 6 GB virtual machine and Claude sessions all share 16 GB. Count what runs at once and decide whether to lower Colima's memory, cap how many lanes run together, or add RAM (a new Mac). | Dane's decision for hardware or Colima's size; a session can measure |
| 7 | **Keep 50 GB or more free on the internal disk.** The disk ran full on Dec 2 around 8 PM, the same evening as the second crash; a full disk makes swap and the compressor fail. The lanes' logs showed `No space left on device`. Today there is 62 GB free. | A session (a free-space alarm is a separate ticket) |
| 8 | **Tell Dane after a crash** is SP-512, and **Colima coming back by itself** is the StarCaster ticket below. | Other tickets |

## Ready-to-file StarCaster ticket: Colima starts cleanly after a crash

Not filed. It is StarCaster's work (the LaunchAgent lives in StarCaster's setup
as `com.starcaster.colima`), so it waits for Dane's go. Text, ready to paste
into StarCaster's queue:

> **Title:** Make Colima start cleanly after the Mini crashes
>
> **Why:** After the Dec 6 crash, Colima (the program that runs the 18
> Supabase containers for StarCaster and WaveCenter) did not come back. The
> crash left a stale `~/.colima/_lima/colima/ha.sock`, and
> `~/Library/Logs/colima-launchd.log` shows `colima start` failing at 7:38 AM
> with "connection refused". The local databases stayed down until a
> hand-run session ran `colima stop --force` and
> `launchctl kickstart -k gui/$(id -u)/com.starcaster.colima` at 8:54 AM.
>
> **What to build:** a start wrapper script that the LaunchAgent runs instead
> of `colima start` directly. It runs `colima stop --force`, removes the stale
> files under `~/.colima/_lima/colima/` (`ha.sock`, `ha.pid`, and any other
> `*.sock` or `*.pid` whose process is not alive; check each pid with `kill -0`
> before removing it), then runs `colima start --cpu 4 --memory 6 --disk 60`
> (today's arguments, taken from the existing plist). It retries up to three
> times, 30 seconds apart, and exits non-zero with the last error in the log
> if it still fails. `com.starcaster.colima`'s plist points at the wrapper.
>
> **Acceptance:** with a stale `ha.sock` placed by hand, a kickstart of the
> LaunchAgent leaves `colima status` running and the Supabase containers up.
> With Colima already running, the wrapper leaves it up (stopping a healthy
> instance is wrong: it checks `colima status` first and does nothing if
> it is running). `npm run verify` passes.
>
> **Not covered:** telling Dane when it fails (SP-513).

## What the report on the three freezes did not do

No LaunchAgent changed, nothing rebooted, no code changed, and nothing filed.

## When the desktop session ends and the Mini keeps running

Three times the Mini did not restart at all. Its WindowServer (the part of macOS
that draws the screen) hung, macOS ended Dane's desktop session, and the Mini
sat at its login window:

| When | Report |
|---|---|
| Tue Dec 1, 11:39 PM | none kept on the Mini now |
| Tue Dec 8, 6:52 AM | `/Library/Logs/DiagnosticReports/WindowServer-2026-12-08-065236.ips` and `WindowServer_2026-12-08-065242_mac-mini.userspace_watchdog_timeout.spin` |
| Sat Dec 12, about 2:30 AM | not looked for; the WindowServer started again at 2:37 AM |

Nobody has read the Dec 8 reports for a cause. On Dec 12 every lane's log
stopped between 2:16 and 2:29 AM and nothing ran until Dane restarted the
Mini at 9:07 AM: a "merge" he wrote on SC-993 at 8:27 AM, and the three
tickets queued behind it (SC-994 to SC-996), sat still all morning, and
nothing told him (the outside check-in was still off; SP-585). This section is what happens
and how to bring the Mini back.

**What keeps running.** The system services, which macOS runs with nobody
logged in: the tracker and its nightly backup (SP-491, installed 2026-12-04)
and Tailscale, which carries the public address (SP-492, installed on the
Mini 2026-12-08 at 10:49 AM). So the tracker answers on the network and at
https://spirality.alphire.agency through a desktop crash.

**What stops.** Every job that lives in the desktop session, on every
project: the loop lanes and relays, Colima, StarCaster's workers, Phoebe's
server. They stay stopped until someone logs in. On Dec 8 nothing was built,
reviewed or merged from 6:52 AM to 8:43 AM.

**Nothing on the Mini says so.** The heartbeat runs inside the relay, which
has stopped too. The crash alarm and the after-restart check
([WATCHDOGS.md](WATCHDOGS.md#a-restart-after-a-crash-sp-512)) look only after
a restart, and this is not one. The one watcher that can tell Dane is the
[outside check-in](WATCHDOGS.md#the-outside-check-in-sp-450), whose pings
stop with the relay, and on 2026-12-08 it was not set up (the relay's log
said `check-in: not set up (no CHECKIN_URL in Doppler)`). Turning it on is
Dane's: a browser sign-in and a secret value.

**How to tell it from a restart**, from any Mac on the network:

```bash
ssh mac-mini.local 'uptime; stat -f %Su /dev/console; ls -lt ~/loop-logs/*.log | head -5'
```

An `up` of days means it did not restart. `root` owning the console means
the login window is showing and nobody is logged in (`daneofearth` means he
is). Every lane's log last written in the same minute is the moment the
session ended.

**Bringing it back.** Logging in is enough: the jobs start at login. On
Dec 8 Screen Sharing could not do it. It showed only black, and a restart
asked for there never reached the Mini (its `uptime` still said two days).
The Mini's log shows Screen Sharing accepting Dane's password at 8:37 AM; the
Screen Sharing service had been running since the day before and had lost
its link to the WindowServer that restarted at 6:52 AM, so it had nothing to
show. So restart the Mini over ssh. It needs the Mini's administrator
password, so it is Dane's, in the **MacBook's** Terminal:

```bash
ssh -t mac-mini.local sudo shutdown -r now
```

The Mini logs Dane in by itself after a restart (`defaults read
/Library/Preferences/com.apple.loginwindow autoLoginUser` answers
`daneofearth`, and FileVault is off), so every job starts with no Screen
Sharing at all; on Dec 8 the lanes were running a minute after the 8:42 AM
boot. If ssh does not answer either, hold the Mini's power button for ten
seconds and press it once more.

**Use a clean restart, never the power button first.** When the Mini asks to
restart, choose Apple menu > Restart on the Mini, or run the `ssh -t` line
above from the MacBook. On 2026-12-12 at 9:29 PM the Mini was powered off by
hand at a restart prompt; a hard power-off can leave a half-written file
(a launch file, the tracker's database) damaged. Every lane still came back
except one, for a reason any restart can trigger (the stale lock, below).

A hand-run session cannot do the restart: `sudo` wants the password, and on
Dec 8 the session's own permission check refused both a password-free
restart and, later, a change to a launch file on the Mini, the second even
after Dane said "go". Each went to Dane as one `ssh mac-mini.local '...'`
line for the MacBook's Terminal. A command built that way needs no clipboard
shared with the Mini and cannot be pasted into the wrong machine's window.

A Screen Sharing window left open on the MacBook through the restart came
back without its shared clipboard: nothing copied on the MacBook would paste
on the Mini. What was suggested, after which paste worked: quit Screen
Sharing, connect again, and check Edit > Use Shared Clipboard.

**What to check once it is back.** The after-restart check prints its own
line in the relay's log (`after restart: ... all jobs back`). On Dec 8 that
line was wrong (below); the check now names a damaged launch file (SP-572).
Looking yourself is still a cheap extra check:

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://spirality.alphire.agency/     # 200
ssh mac-mini.local 'zsh -lc "cd ~/WebApps/spirality && ./scripts/install_tracker_funnel.sh --status"'
ssh mac-mini.local 'for f in ~/Library/LaunchAgents/*.plist; do plutil -lint "$f" >/dev/null || echo "DAMAGED $f"; done'
ssh mac-mini.local 'ls -lt ~/loop-logs/*.log | head -40'                       # every lane written since the boot
```

**A lane that refuses to start after a reboot.** A project still on its old
wizard copy of the loop (`scripts/loop_runner.sh` in the project's own
folder) keeps a lock folder per lane, `~/loop-logs/<project>-<lane>.lock`,
holding the process number (pid) of the runner. The old copy only asks
whether that pid is alive. After a reboot the Mini hands out pids afresh, so
the old pid can belong to a different job, and the lane refuses to start for
good: its launchd log
(`~/Library/Logs/com.<project>.<lane>.launchd.log`) repeats `already running
(pid N ...). Refusing to start a second.` every five minutes, and the
after-restart check names it `not back ... (last exit 1)`. Restarting the job
(`launchctl kickstart`) hits the same refusal. On 2026-12-12 Normie's review
lane was stopped this way for about 17 hours: its lock named pid 919, which
after the 9:29 PM reboot was Spirality's own build lane. The repair, from the
MacBook, is to check what the pid is now and, only if it is not that lane,
remove the lock; launchd starts the lane within five minutes:

```bash
ssh mac-mini.local 'cat ~/loop-logs/normie-loop-review.lock/pid; ps -o lstart=,command= -p <that pid>'
ssh mac-mini.local 'rm -rf ~/loop-logs/normie-loop-review.lock'    # only if the command is NOT normie's loop-review
```

Spirality's own runner checks that the lock's pid is running that lane's
command (`lock_holder_live` in `scripts/loop_runner.sh`), so it cannot be
fooled this way; the old copies go away as each project moves onto a
Spirality release (#500, #506).

While nobody is logged in, `launchctl list` over ssh shows no desktop jobs
at all and `launchctl print gui/$(id -u)` answers `Could not print domain:
125`. That is itself the sign the desktop session has ended, not a fault in
ssh; once Dane is logged in both list the lanes.

**What Dec 8 turned up.**

- **A fix that was merged but not installed.** After the Dec 1 crash,
  SP-492, "Run Spirality's own Tailscale as a system service that starts at
  boot", merged on 2026-12-04. Its last step is one command that needs the
  administrator password, so only Dane can run it, and it had not been run.
  The second crash took the public address down the same way: it answered
  502 from 6:52 AM until the Mini was restarted at 8:42 AM. He ran it on 2026-12-08; `--status` above now says
  `tailscaled: system service`. The ticket was `Live` the whole time: a
  ticket's status says the code merged, not that the Mini runs it.
- **One lane did not come back.** WaveCenter's review lane
  (`com.wavecenter.loop-review`) was down from 6:52 AM to 9:51 AM, because
  its launch file had been overwritten two days earlier by a command meant
  only to read it (`DOCTRINE 6.27`). The repair was to copy the damaged file
  aside (`~/loop-logs/com.wavecenter.loop-review.plist.damaged`), write the
  file again from WaveCenter's build lane's (the same but for the lane's
  name), check it with `plutil -lint`, and load it with
  `launchctl bootstrap gui/$(id -u) <the file>`.
- **The after-restart check said `all jobs back` while that lane was not
  loaded.** Why, and what it does now, is in
  [WATCHDOGS.md](WATCHDOGS.md#jobs-that-did-not-come-back-after-a-restart-sp-513).
