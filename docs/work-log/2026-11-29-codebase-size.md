## 2026-11-29 — Show the codebase size on the project overview page (#367)

A project's Overview page now says how big its code is. In the Key Metrics
column, under the task figures, **Codebase Size** shows the total (for
example "1.9 MB of code") and the three languages that make up most of it,
each with its share.

The number comes from GitHub, which already counts the code in every
repository by language; the tracker asks it through the same `gh` command it
uses to check pull requests. It asks at most once an hour per project, so
opening the page stays quick and GitHub is not asked over and over. If
GitHub cannot be reached, the page says "Could not be read" rather than
showing a misleading zero, and a project with no repository linked says
"No repository". The demo tracker shows a made-up figure and never calls
GitHub.

This was the last of the four slices of the Overview page Dane asked for
in "Create project overview page".
