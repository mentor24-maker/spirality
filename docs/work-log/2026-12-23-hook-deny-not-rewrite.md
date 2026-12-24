## 2026-12-23 — Stop the tracker hook rewriting commands after the safety check

Project lanes got a hook that quietly changed every `npm run clickup` command so it reached Spirality's tracker door. Claude Code's safety check had already read the original command, so when the hook changed it afterwards, the check sometimes gave no verdict, and the pass failed and texted a false alarm.

Now the hook changes nothing. It refuses a bare `npm run clickup` and its reason holds the full corrected command to send again, so the safety check reviews exactly what runs. A new start-of-session note tells a project's pass up front to write the corrected form, so the refusal is rarely met. Spirality's own passes are untouched. The fix reaches project lanes with the next release.
