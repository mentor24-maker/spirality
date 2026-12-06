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
a disk driver or a named process in its backtrace.

## The verdict

1. **The reports do not name the cause.** Neither backtrace reaches a USB
   driver, a disk driver or any process. Anyone who says the reports prove
   the USB drive caused it is guessing.
2. **The one fault that both reports show is memory pressure.** The
   memory compressor was at its segment limit (marked BAD) both times. A Mac
   in that state can stop answering for a long time, long enough for
   `watchdogd` to miss its check-ins. How sure: **medium**. It is in both
   reports and the other signs fit it (the Mini runs 21 lanes, Colima with 18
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
   ("Backup", 4 TB, exFAT-style Microsoft Basic Data); `diskutil info` says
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
| 5 | **Record what is happening when it freezes.** Add a small job that every minute writes `memory_pressure`, `vm_stat`, `sysctl vm.swapusage`, the biggest memory users and the list of processes in disk wait (state `U`) to a log, keeping the last day. The next crash then comes with a picture of the minute before it. Not built here: it is a code change, so it needs its own ticket. | A session, on a new ticket |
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

## What this page did not do

No LaunchAgent changed, nothing rebooted, no code changed, and nothing filed.
