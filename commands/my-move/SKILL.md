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

3. **Check whether database files are waiting to be run.** StarCaster keeps
   a standing ticket named "SQL waiting for you". It stays Live and unclosed,
   so neither queue above shows it. In `~/WebApps/starcaster`, run
   `npm run clickup -- get --task SC-823` and decide from what it prints, not
   from `waiting`. The name is the ticket's identity: if `name:` is not exactly
   "SQL waiting for you", the ticket has been replaced.
   - The description starts "# N file(s) waiting": list it under StarCaster,
     even though nobody queued it. The link is
     `http://mac-mini.local:4180/tickets/SC-823`. It has waited since the
     earliest "Reached main:" date on it. The action is "Run these N files in
     Supabase (StarCaster project), in this order: <file>, <file>", taking
     the files in the ticket's numbered order.
   - It starts "# Nothing waiting": leave it out.
   - Anything else (the read fails, the name differs, it says "CANNOT TELL",
     or its "last checked" time is more than 3 hours old): say "Could not
     tell whether SQL is waiting" and why, in one line. If it shows an older
     list, you may add it, marked as old. Never answer "Nothing is waiting on
     you" without that line beside it.

4. **For each item, work out the one action.** Read the ticket's latest
   question card or comments and say exactly what he does: "Reply 'go'",
   "Reply 'merge' after trying <link>", "Choose A or B", "Paste the key into
   Doppler (project, config, name)". If the action has to happen on the Mini,
   say so and have him check the prompt shows `daneofearth@mac-mini`.

5. **Answer.** One line first: "Nothing is waiting on you" or "N things are
   waiting on you". Then group them by project, oldest first. For each:
   ticket id and exact title as a link, how long it has waited, and the
   action. Times are in Mountain time.
