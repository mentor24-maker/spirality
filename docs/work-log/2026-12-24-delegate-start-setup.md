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
