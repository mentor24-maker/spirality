## 2026-12-27 — Remove finished work folders that hold only tool-written files

The hourly clean-up of finished work folders was leaving many behind for two harmless reasons, which is part of why the Mini kept running out of disk space.

First, Next.js's development server writes an `AGENTS.md` file (and sometimes nudges `next-env.d.ts`) into every project it runs in. The clean-up saw those as "uncommitted edits" and kept the folder. Now it opens the file and checks it really is the tool's own: an `AGENTS.md` must be new and contain nothing outside Next.js's own marked blocks, and a `next-env.d.ts` must differ from the saved copy only in its generated import and reference lines. If so, it sets that one file aside (deletes it, or puts the saved copy back) and removes the folder the ordinary way, never forced. One line added by hand, or any other changed file, still keeps the folder.

Second, the virtual machine that Colima runs holds every folder open, so the clean-up thought a program was using them. Now that machine counts only if Docker shows a container, running or stopped, mounting a path inside the folder. If Docker cannot be read, the folder is kept.

The log line for a removed folder now names the tool-written files that were set aside. The list of known tool files lives in the shared code (`lib/worktreeFacts.mjs`) because the file formats belong to the tool, not to any one project.

Review sent it back with five problems, all fixed. A `next-env.d.ts` line is generated only if it is `next` or `next/...` and imports from Next.js's own `.next/types` folders, so a hand-added reference to another package keeps the folder. A running program keeps a folder that has tool files to set aside, whether its pull request is merged or closed. A staged `next-env.d.ts` is restored from the saved copy, so git no longer refuses the removal. A container mounting a folder above the work folder now keeps it. Docker gets a ten-second limit, and running out of time counts as "could not be read". Each file is also checked again just before it is deleted or restored.
