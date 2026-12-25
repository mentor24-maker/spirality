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
