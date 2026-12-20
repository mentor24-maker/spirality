## 2026-12-08: Alerts Needing You lists things that do not need Dane

1. > These Alerts seem to be out of date. The pipeline seems to be flowing. Does that SQL still need to be run? We already have a ticket for condensing these. But we need to make sure this isn't giving me a bunch of busy work. Don't show me an alert that doesn't really require my attention.
   >
   > [a screenshot of the Reporting page's Diagnostics panel showing "Alerts Needing You: 5"]

   Led to: an answer and two tickets. Of the five alerts one needed him (StarCaster's `public_submit_counts.sql`, still missing on production by `npm run sql:unapplied`); two were Phoebe review-lane failures that had since passed; two were StarCaster lanes that could not read the long-lived Claude sign-in, a bug. Filed [SP-553](http://mac-mini.local:4180/t/SP-553), "List only what needs Dane under Alerts Needing You" (this change), and [SP-554](http://mac-mini.local:4180/t/SP-554), "Read the lanes' Claude sign-in from Spirality's folder so StarCaster's lanes can use it".
