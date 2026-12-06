## 2026-12-06 — Cassidy is being renamed Phoebe but Spirality still names its lanes, logs and repository cassidy: make the matching Spirality change for CAS-78 and CAS-81 (#434)

Second send-back. Review found that Spirality's daily clean-up sweeps over
each project (the worktree clean-up and the launch-agent drift check) still
named their stamp and log files after the project's tracker name, so a project
with its own lane name would have kept `cassidy-...` files in the log folder.
The list of projects now carries each one's lane name, and both sweeps use it
for file names while keeping the tracker name for the job label. The manifest
page now also warns that a project running from a Spirality release checkout
must name a release with this change before it writes `laneName`. Two tests
that did not really prove what they claimed now do (the timed-out note's log
path, and the installer's new name clash refusal).
