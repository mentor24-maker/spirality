## 2026-12-01 — Stop logging the tracker's successful reads (#404)

The tracker wrote a line in its log for every single request, and almost all
of them were the page quietly asking "anything new on this ticket?" and
getting a normal answer. Those lines made the log grow by about half a
gigabyte a month and buried the few lines that matter.

Now an ordinary read that worked leaves no line. Everything that changes
something (a comment, a status move), every refusal (a bad sign-in, a page
that does not exist) and every error is still logged exactly as before, so
the log is short enough to read when something goes wrong.
