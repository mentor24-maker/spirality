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
