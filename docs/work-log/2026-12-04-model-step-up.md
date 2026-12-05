## 2026-12-04 — Move a ticket up one Claude model after a send-back or a time-limit stop (#422)

When the build lane is set to pick its model by ticket, cheap models take the small jobs. The risk was a ticket the cheap model could not finish getting the same cheap model again. Now a ticket that has been sent back, or whose earlier pass ran out of time, builds one model up on its next pass (Haiku to Sonnet to Opus). The log line says why. If the ticket's history cannot be read, the pass keeps the first choice and logs one line saying so.
