## 2026-12-28 — Clear Production SQL warnings for projects with no database folder

When a project stopped naming a database folder, its old "Production SQL"
warning stayed on Waiting on You for good, because nothing told the tracker
the check no longer applied. Now the relay's check removes that report itself
when it runs and finds no database folder. The warning disappears from
Waiting on You, the red banner, the morning text and Overall Health, and no
"ok" is sent, because production was never read.

To make that possible the tracker gained its first way to remove a health
report: one check's report in one project, for loop sign-ins only, read back
to confirm it is gone. The door has `health-report --check "<Name>" --clear`
for it. A check that simply stops running still keeps its last alarm, and a
manifest that cannot be read, or a database folder with no reader settings,
clears nothing.

### Review fix: clear the right project

The report script now tells the ticket door which project folder it was given. Before, a run by hand for one project could remove another project's alarm and still print that it worked. The same fix covers sending a report. A new test checks that the door is started for the named project even when another is set in the environment.
