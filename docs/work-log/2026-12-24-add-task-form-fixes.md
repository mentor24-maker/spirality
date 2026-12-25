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
