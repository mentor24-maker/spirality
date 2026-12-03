## 2026-12-02 — The tracker and Tailscale stop when the Mini's desktop session ends: run them as system services that start at boot (#414)

On the night of December 1 the Mini's desktop session crashed, and the
tracker went down with it, because it only runs while someone is logged in.
The fix is to run it as a service the Mac starts at boot. This is the first
of three steps toward that, and it changes nothing you can see yet.

After every merge, the relay restarts the tracker so it runs the new code.
It used to do that with a command that only reaches programs in the
logged-in desktop session. Once the tracker is a boot service, that command
would need an administrator password, which the relay does not have. So now
the relay simply asks the running tracker to stop (after checking it really
is the tracker), and the Mac starts it again on the new code a moment later.
That works the same wherever the tracker runs. If anything goes wrong, the
relay's log still says so in capitals, with what to do about it by hand.

Review caught two of those hand instructions being wrong, and they are now
fixed. When the tracker is already down, the log no longer offers a "stop
it" command (there is nothing to stop); it says the Mac should be starting
it, to check the tracker's log, and how to start it by hand. When some
other program is sitting on the tracker's port, the log no longer offers a
command that would stop that program; it says to find out what it is first.
