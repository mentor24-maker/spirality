## 2026-12-01 — Close the spellings that get a lane past the merge and secrets guard (#393)

The lanes have a guard that stops them from merging a pull request or reading
a secret, even if a ticket's text tells them to. The second Bug Hunt found it
only recognised the plainest way of typing those commands: a setting put in
the middle, the program looked up by name first, or its name in quotes all ran
the same command and got through.

The guard now rewrites each command into one plain spelling before checking
it, so all of those forms are refused, while the two harmless Doppler commands
the loop needs and everyday GitHub commands still run. A test runs every
spelling the Bug Hunt found through the real guard. It remains a speed bump
rather than a wall; keeping the operator's sign-in out of the lanes' reach
(SP-465) is the real fix.
