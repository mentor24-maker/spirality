## 2026-11-28: SP-426, a ticket's Kind renamed Type

1. > We currently have a field named 'kind' on the task object. Let's rename that field to 'type' and go back and update whatever code or data needs to be updated accordingly.

   Led to: [SP-426](http://mac-mini.local:4180/t/SP-426), "Rename a ticket's Kind to Type everywhere: the store, the API, the door, the page and the docs", filed and built by this hand-run session. The `kind` column, API field, door flag, page labels, contract and skills became `type`, and the live database renames its column on start-up, keeping every value and relabelling its history. Because StarCaster's own copy of the door still sends and reads `kind`, the tracker and the door accept the old name for now ([work log](../work-log/2026-11-28-ticket-kind-to-type.md)); a follow-up ticket removes it.
