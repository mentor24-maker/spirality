## 2026-11-30 — Add a check-in watcher that runs off the Mini (#378)

Every warning the loop sends, including its text messages, comes from the
tracker on the Mini. If the Mini lost power, its internet or its disk space,
or the tracker itself stopped, nothing could send a warning, and the quiet
looked exactly like a good day.

Now, every time the relay wakes, the heartbeat also sends a small "I'm still
here" signal to an outside service of Dane's choosing. That service expects
the signal every few minutes; when it stops arriving, the service texts or
emails Dane. So a dead Mini is reported by something that is not on the Mini.

The signal goes out only when the tracker answered that wake, so a stopped
tracker sets off the outside alarm too. The service's address is a secret
kept in Doppler and is never printed. Until Dane signs up for a service and
stores its address, the relay's log simply says "not set up" each wake;
`docs/WATCHDOGS.md` lists the four steps to turn it on.
