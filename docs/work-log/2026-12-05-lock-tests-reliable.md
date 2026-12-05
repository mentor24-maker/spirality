## 2026-12-05 — Make the loop-runner lock tests reliable (#425)

Two lock tests failed now and then on the CI machine with no code change, and
one of them held an approved pull request red overnight. The first was a real
(small) fault in the lock code: when a runner takes over a stale lock it claims
it, and then claims it again a moment later, and the second claim emptied the
`boot` note for the instant it took to look the boot time up. A test (or a
real reader) looking in that instant saw an empty note. The lock now works each
note out first and puts it in place by a rename, so no reader ever sees one
empty, and the test waits for every note it checks. The second test, two or
three relay passes racing for one stale lock, did not fail in about 100 Linux
runs and 50 Mac runs under load, so its cause is not found; it is left as it
was, and the pull request says so.
