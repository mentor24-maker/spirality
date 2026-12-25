## 2026-12-24 — Fix Add Task form still has issues

The Add Task box now matches what Dane asked for. The Project dropdown shows on
every Tasks page, not only All Projects: on a project's page it starts on that
project, and picking another files the task (and runs Suggest Next Tasks and
Closest to Launching) there. The Suggest button now reads Write while the
Suggest side is showing, so it says where a press takes you. The box's X is
larger and bold, and every button along the bottom (Suggest Titles, Submit
Task, Suggest Again, Close) is green at every stage. The UI doctrine and the
page's tests say the same.

### Rework: the right column on a project's page

Review found that Closest to Launching read "No open tasks." on a project's List and Lanes pages, because that page's tickets carry no project name to match against the picker. They now take the page's project, and the first time the box opens every project's tasks are read so picking another project shows that project's tasks. A test pins both.

### Rework: a pick that lingered, and a page that stopped refreshing

Review found two faults. A project picked in the box on one project's page stayed picked after leaving it, so a later task could be filed into the wrong project; the pick now lasts only across redraws of the address it was made on, and filing from either side clears it. And after filing into another project from a project's page, the page never refreshed itself again, because its record of the page showing still named the old address; the redraw now renews that record when the address was moved on purpose. Small tidy-ups: Closest to Launching names each task's project whenever the list is unfiltered, says so when every project's tasks could not be read, the "went into the project picked" note matches the picker, and the decision that choosing Pick a Project on a project's page falls back to that page's project is written down and pinned.

Round four: a project picked in the box on a project's page was still remembered when he left and came back to the same address. The router now drops the pick the moment the address changes, keeping it only across the page's own redraws; the memory lives in code the tests can run, so the new test walks pick, leave, return.
