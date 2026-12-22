---
name: my-move
description: List everything that is waiting on Dane, the operator, across every project the loop runs (Spirality, StarCaster, WaveCenter): tickets in "Needs your input" or "Ready to launch", pull requests waiting for his merge word, and anything only he can do (a real secret value, a billing screen, a browser login, a decision that is genuinely his). Read live, never from memory, oldest first, each with the one action it needs and a link. Use when the user runs /my-move or asks "what's waiting on me?", "what do I need to do?", "anything for me?" or "where am I needed?".
---

# What is waiting on Dane?

The user wants one list of every move that is theirs, across all projects,
so nothing sits in a queue because they didn't know it was there.

1. **Read every project's queue live.** Each project has its own tracker
   door; run it from that project's repository:
   - Spirality: `~/WebApps/spirality`. On the MacBook, prefix
     `TRACKER_API_URL=http://mac-mini.local:4180` and run outside the
     sandbox.
   - StarCaster: `~/WebApps/starcaster`. WaveCenter: `~/WebApps/wavecenter`.

   In each, run `npm run clickup -- queue --status "Needs your input"` and
   `--status "Ready to launch"`. Confirm each with
   `npm run clickup -- waiting --task <id>` (exit 3 means it really is
   waiting on him). A ticket the check says isn't waiting goes in a short
   "Looked like yours, isn't" note, not the main list. If a project can't
   be read, say so in the answer; never leave it out quietly.

2. **Find what the queues don't show.** Open pull requests in each project's
   GitHub repository that are green and waiting on his merge word
   (`gh pr list --repo <owner/name>`), and anything in this thread that only
   he can do: a real secret value, a billing screen, a browser login, a
   decision that is genuinely his.

3. **Check whether database files are waiting to be run.** A project's
   check reports this as its "Production SQL" health report, which no queue
   above shows. In each project's repository, run once:
   `npm run clickup -- health-reports`. It prints one tab-separated line per
   report: project, check, state, note, age, and `STALE` at the end when the
   check has stopped reporting. Decide from the "Production SQL" line, not
   from `waiting`.
   - State `alarm`: list it under that project, even though nobody queued
     it. The line is the note, how long it has waited (the age), and the
     action "Run the files the note names in the project's Supabase, in the
     order the project's ticket page gives". The link is
     `http://mac-mini.local:4180/list/<project>`.
   - State `warn`: the check could not read production. Say "Could not tell
     whether SQL is waiting for <project>" with the note as the reason.
   - State `ok` and not `STALE`: leave it out. No "Production SQL" line at
     all means that project has no such check: leave it out too.
   - `STALE`, whatever its state (a stale `alarm` stays an alarm; a stale
     `ok` clears nothing): say "Could not tell whether SQL is waiting for
     <project>: its check stopped reporting <age>", and for a stale `alarm`
     also list it, marked as old.
   - The command failing (non-zero exit): say "Could not tell whether SQL is
     waiting for <project>" and the error line, in one line.
   - Never answer "Nothing is waiting on you" while any project has a stale,
     warn or unreadable report; say that line beside it.

4. **For each item, work out the one action.** Read the ticket's latest
   question card or comments and say exactly what he does: "Reply 'go'",
   "Reply 'merge' after trying <link>", "Choose A or B", "Paste the key into
   Doppler (project, config, name)". If the action has to happen on the Mini,
   say so and have him check the prompt shows `daneofearth@mac-mini`.

5. **Answer.** One line first: "Nothing is waiting on you" or "N things are
   waiting on you". Then group them by project, oldest first. For each:
   ticket id and exact title as a link, how long it has waited, and the
   action. Times are in Mountain time.
