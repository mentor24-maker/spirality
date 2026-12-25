## 2026-12-24 — Let Phoebe's chat start a project's onboarding run

Until now only a person at the setup page could save a new project's answers,
and the page only showed a command to paste into a Terminal. This adds a new
permission, `setup`, for a delegate sign-in (the kind Phoebe has, acting for
Dane), and a call that starts the onboarding wizard in the background. The run
always uses `--no-prompt`, so it stops at every step that is Dane's: the
sign-ins, a cost approval, the domain records and the merge. Only one run per
project goes at a time, and each start is recorded under the name of whoever
made it, with the person it acted for. Dane gets the same thing from a new
Start Setup button on the setup page. The command that gives Phoebe the
permission is written in the docs for Dane to run; the loop does not run it.

Review sent it back, and it now also keeps a log of each started run and how
it ended, so a run that dies at once is shown on the page with the reason
instead of silently. The wizard takes a lock of its own, so a run started from
a Terminal and one started from the button can never go together. While a run
goes the page shows it, with no Start Setup button, and the "has started"
message now stays on screen.

A second review round fixed more. A start whose program could not be launched
used to take the whole tracker down (the error had nothing listening for it);
now it answers with a failure and the tracker carries on. A setup already
finished is refused, so a start can no longer put an onboarded project back
mid-setup. The wizard writes its own end into the run record, so a run that
outlives a restart of the tracker is still shown; two starts at the same moment
can no longer both take the lock; another project's wizard on a reused process
id no longer blocks a start; the "ended early" box goes once a later run gets
past it. Times show in Mountain time, and the log is read from its tail only.
Still not proven: no run was started from the live tracker's own service
through a real step; only stand-in children were tested.
