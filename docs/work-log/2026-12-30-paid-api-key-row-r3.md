## 2026-12-30 — Let the pipeline switch to a paid API key on Settings

Review's third round found two presses that told the wrong story, and I fixed both. Choosing a plan account while the paid key was on could say "Not switched" when the account had in fact changed: the page now reads the table again after any failed press, says "Not switched" only when nothing changed, and the lanes are woken as soon as the new account has been read back. The paid key's press now checks whether the lanes have paused it (no credit, spend limit) and, if so, refuses with the reason and the time instead of claiming the lanes start again.

Also: a paid switch left on with no key stored is now shown on the page, so a key saved later is not used by surprise, and the tracker checks once a minute after it starts whether a plan account has come back, so the restart that follows every pull of main no longer restarts the 15-minute wait.
