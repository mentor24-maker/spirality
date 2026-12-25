## 2026-12-24 — Fix five small faults in what the onboarding wizard writes

When Spiral Pictures was set up, the setup wizard got five small things wrong. None stopped the setup, but each would repeat for the next project, so they are fixed now.

- **Dane's words on the setup ticket.** The wizard now takes `--asked-file <file>` and hands it to the step that files the setup ticket, so the ticket's "Asked" section holds his words instead of "not recorded". The rerun line it prints carries the flag too. With no file the ticket still says so; nothing is invented.
- **Protected files.** A new project's settings file now lists only the protected files the setup itself writes (`CLAUDE.md`, `.claude/settings.json`, `.github/workflows/`) plus the project's own extras, not Spirality's folders the project does not have.
- **No Mini folder path in `CLAUDE.md`.** The by-hand line says "this project's folder" in words.
- **The `verify` workflow.** It reads the project's `.nvmrc` when it has one (otherwise the answers' Node version) and can only read the repository (`permissions: contents: read`).
- **The leftover `spirality-setup` branch.** When the setup pull request was merged by hand, GitHub kept the branch. The last step now deletes GitHub's copy, reads it back, then deletes the local copy, but only when a merged setup pull request was made from that exact commit and its merge commit is on `main`. Any doubt leaves both, with a note saying why. A deletion that did not happen is reported as a failure.

Projects already set up are not changed.
