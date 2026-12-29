## 2026-12-29 — Add the npm run audit command that runs an audit on the Mini

First part of "run an audit on the Mini". An audit ends with one report ticket, and several later pieces (the background run, and the step that files the findings Dane picks) must agree on what that ticket looks like. This change writes that shape down once and adds the command that files the ticket.

- `lib/auditReport.js` holds the three levels (light, standard, deep) with how many findings each report may hold and how long a run may take, the ticket's name, tag and type, the two fixed marker lines, the text a ticket carries while the audit is running, the scope line that heads a finished report, and a check that a finished report has its scope line and its findings under numbered headings.
- `npm run audit -- --project <folder> --level light|standard|deep` files that ticket in the named project's queue (Spirality's own by default), reads it back and prints its link. It starts no audit yet; the background run, one-at-a-time lock, time limits and failure handling come in the next ticket.

Nothing project-specific is written into the code: the project's name and tracker address come from its own manifest.

### Review fixes

The first review found the command refused projects whose settings file uses the older `productSlug` name (PressPlay, Normie); it now reads settings through the shared loader. The report check no longer passes a report whose findings are headed in the wrong shape, ignores numbered headings inside code blocks and later sections, and fails a scope line that does not name the commit the next audit starts from. A failed filing only says "nothing was filed" when the door refused before writing, and a relative `--project` is read from the folder the person typed it in.

### Round 3 of review

The report check now reads headings the way a person would: a numbered heading of the wrong shape (`## 2. B`, `### 1: A`, `### Finding 1. A`, bold numbers) is reported and never hides the findings after it. Code fences follow the usual rules, and a fence that is never closed is a problem. A report with no text under its marker lines no longer passes as a clean audit. The follow-up ticket for the background run, lock and limits is filed (SP-862), and SP-855 now waits on it.

### Round 4 of review

Guessing at heading shapes kept missing one, so a finished report now states its own count on a fixed line, `Findings: <N>` (0 for none), beside the two marker lines. The check fails the report when that number differs from the findings it can read, says both numbers, and names any numbered heading of another shape as the likely cause. Findings grouped under their own headings, findings with no number, and Windows line endings (now read as plain ones) are all covered; a report numbered the way the audit command lists its sections passes.
