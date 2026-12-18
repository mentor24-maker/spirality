## 2026-12-17 — Let a lane restart its project's own server instead of asking Dane (#542)

A project's server keeps running old code until it is restarted. Spirality
already restarted it after a merge, but a new key saved in Doppler changes no
file, so nothing restarted it, and on CAS-262 a lane handed Dane the restart on
a card. Restarting a server is not something Dane should ever be asked for.

There is now one command, `npm run clickup -- restart-server`. It restarts only
the server the project's settings file names, takes no name so it cannot be
pointed anywhere else, and counts the restart as done only when a new process
answers on the port; it then says when it started, in Mountain time.
`--dry-run` shows what it would restart and restarts nothing. The build skill
and the contract now tell lanes to run it themselves.
