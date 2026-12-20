## 2026-12-07 — Let a project's own checks report their health to the Diagnostics section

Some things only one project or one machine can check, such as a Google Drive
sign-in. There is now one command a project's own check can run to say it is
fine, needs a look, or is broken. The Reporting page shows it under that
project as Green, Amber or Red. If the reports stop arriving it shows Cannot
Tell, so a check that died cannot look healthy. No checks send reports yet:
adding that call is a small ticket in each project's own queue.
