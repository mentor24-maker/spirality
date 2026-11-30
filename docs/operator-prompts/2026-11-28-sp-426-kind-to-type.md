## 2026-11-28: SP-426, a ticket's Kind renamed Type

1. > We currently have a field named 'kind' on the task object. Let's rename that field to 'type' and go back and update whatever code or data needs to be updated accordingly.

   Led to: [SP-426](http://mac-mini.local:4180/t/SP-426), "Rename a ticket's Kind to Type everywhere: the store, the API, the door, the page and the docs", filed and built by this hand-run session. The `kind` column, API field, door flag, page labels, contract and skills became `type`, and the live database renames its column on start-up, keeping every value and relabelling its history. The session believed StarCaster's own copy of the door still sent and read `kind`, so the tracker and the door kept accepting the old name ([work log](../work-log/2026-11-28-ticket-kind-to-type.md), [PR #354](https://github.com/mentor24-maker/spirality/pull/354)). It had read a local StarCaster folder last pulled 2026-11-25; StarCaster had deleted that copy on 2026-11-26. [SP-427](http://mac-mini.local:4180/t/SP-427), "Stop accepting a ticket's old name Kind once StarCaster's copy of the door says Type", removed the old name the same day ([PR #355](https://github.com/mentor24-maker/spirality/pull/355)).

2. > /doc-it

   Led to: [SP-430](http://mac-mini.local:4180/t/SP-430), "Write down that another project is read from its remote main, and which projects still carry a loop copy": [DOCTRINE 6.26](../DOCTRINE.md), "Read another project from its remote main, never this machine's folder"; [ONBOARDING_A_PROJECT.md](../ONBOARDING_A_PROJECT.md), gap 1, corrected (StarCaster carries no copy; PressPlay does); `CLAUDE.md`'s "Today StarCaster and WaveCenter each run their own copy" corrected; two memories updated (the MacBook's tool paths, and the two tests `verify` fails there on unchanged `main`).

3. > yes, ticket it in StarCaster's queue

   Led to: [SC-948](http://mac-mini.local:4180/t/SC-948), "Make the ticket-class backfill script and its table say type instead of kind", in StarCaster's queue as Requested. Read on StarCaster's `origin/main` first (DOCTRINE 6.26), which showed the script is not merely out of date: it runs Spirality's current door, so since #355 a re-run would be refused on every write.
