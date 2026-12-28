## 2026-12-28 — Turn auto-merge off only for its own red build

Auto-merge used to switch itself off for any red build on main after its last
merge, even one from a different change weeks later. That is what stopped
StarCaster's auto-merge on December 16, and "resume auto-merging" did not help,
because the same old red build tripped it again.

Now each auto-merge keeps its merge commit and is judged by the build of that
commit alone. A green build is recorded and never read again. A red one turns
auto-merge off, names the pull request and sends one alarm. A build still
running, missing or cancelled is no answer yet and is asked again. Every merge
in the ledger is checked, so a later merge cannot hide an earlier one's red
build, and a resume now sticks.

When main is red because of some other change, auto-merge only waits for that
pass, says so in the log with the commit, and carries on by itself once main is
green. Nothing is switched off and nobody has to type anything. A build or
merge commit that cannot be read still counts as "could not verify", never as
healthy.

**Review fixes.** A "resume auto-merging" now answers only old entries that have no recorded merge commit, so a build still running or unreadable when Dane resumed is still read. A red build is always reported first, even when something else went unchecked in the same pass. A main build that is red but has no recorded answer yet holds the pass instead of being waved through. The hold also ignores pull request runs and skips a commit while any of its workflows is still running.

**Second send-back.** A long hold could still end in the shutdown it replaces: the lane's own ticket kept the merge window while main was red, and after 45 minutes the window read as "stuck" and turned auto-merge off. Now a pass that holds frees the window its own ticket took (a window held by anyone else is left alone), so the next green pass merges as usual. The contract now says an announcement more than a day old is still cancelled, and the build lookup for one commit ignores pull request runs, as the main-build lookup already did.
