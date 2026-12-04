## 2026-12-02 — Run Spirality's own Tailscale as a system service that starts at boot (#416)

Tailscale is the program that carries the tracker's public address. Until
now it ran as one of StarCaster's background jobs inside Dane's desktop
session, so when that session ended on the night of 12/1 (the Mac's screen
manager hung and was restarted), Tailscale stopped too and the public site
was down until Dane logged back in.

Dane can now run one command, once, with his administrator password, and
Tailscale becomes a system service: macOS starts it when the Mini boots,
whether or not anyone is logged in. It runs the same program with the same
saved sign-in, so the Mini keeps its Tailscale name and both public addresses
stay the same, with no new browser sign-in. StarCaster's old job is stopped
and kept to one side; if the new service does not come up signed in under
the right name, the command puts the old job back by itself. A second
command undoes the switch, and the status check now says which kind of job
is running and warns when it is still one that stops with the desktop session.

After review, the switch got safer. If the command is cut off part way (the
Terminal window or the connection closes, which can happen at exactly that
moment because that connection may run over the same Tailscale, or someone
presses Control-C), it now puts the old job back on its own instead of
leaving the Mini with no Tailscale at all, and writes what it did to a log
file. It no longer reports a good install as failed when the public address
needs a few seconds to answer, or when, on a new Mac, the route has not been
put on yet. The printed command now works from any folder, and the undo
waits for Tailscale to answer before it says it worked.

A second review found the same gap one step earlier: a switch cut off while
the old job was still in the middle of stopping, or an undo cut off while
either copy was stopping or starting, could still leave no Tailscale
running. Now the script writes down every job before it touches it, and a
cut-off at any of those moments starts a working copy again: during a
switch, the old job; during an undo, the system service if its file is
still there, the desktop job if not. What it does in that moment now shows
in the Terminal window, not only in the log. The undo waits for the public
address the way the install does. A Tailscale someone started by hand is
no longer mistaken for the new service: the script checks that the process
launchd started is the one holding Tailscale's connection point. And the
printed command no longer depends on the Terminal's search path to find
Node.
