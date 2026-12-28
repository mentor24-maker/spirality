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
