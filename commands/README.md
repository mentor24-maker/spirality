# commands/

A **copy** of Dane's own slash commands for Claude Code sessions, one
`<name>/SKILL.md` per command. The originals live on the MacBook in
`~/.claude/skills/`; the tracker runs on the Mini and cannot read that folder,
so the Docs page's **Commands** section lists this copy (beside the loop skills
in `.claude/skills/`).

Do not edit a file here by hand: change the original, then refresh the copy
on the MacBook and open a pull request with the result:

```bash
npm run commands:copy
```

When a ticket has to change a copy here first (the Mini cannot reach the
originals), its pull request says so, and once it merges a MacBook session
installs the merged file over the original. Otherwise the next copy puts the
old version back. `/my-move` was changed here twice (#460, #592) and never on
the MacBook, and SP-849, "Copy the /audit command into the Spirality
repository" (2026-12-28), nearly undid both. So before committing a refresh,
read its whole diff: lines removed from a command nobody meant to change mean
the original is out of date.

It copies only each command's `SKILL.md`, removes the copy of a command that
is gone, and refuses (writing nothing) when a file looks like it holds a key.
This repository is public: a command must hold nothing secret.
