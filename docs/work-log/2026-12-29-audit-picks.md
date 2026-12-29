## 2026-12-29 — File tickets for the audit findings Dane picks

When an audit finishes, Dane gets a report and a card asking which findings to turn into work. Until now nothing acted on his answer, so his choice went nowhere. Now the relay does, on every pass, with no AI involved.

When he answers (the recommended findings, all of them, none, or typed numbers like "1, 3 and 5"), each finding he picked becomes its own ticket in Requested, tagged audit, holding the finding and a link back to the report. Intake writes it up and his "go" starts it, as for any request. Two picked findings that touch the same file wait on each other so they do not collide. The findings he did not pick get a "Turned down" line on the report, so no later audit raises them again, and the report comes back to him with a card whose move is Close.

If his reply cannot be read, nothing is filed and he is asked once more, with what could not be read named. Running the step twice, or after it stopped halfway, never files a finding twice. A failure is written on the report ticket and raises the usual alarm, and it never stops the relay. Finding details stay inside the tracker: the step's own log lines name ticket ids and finding numbers only.

The audit command's report shape also gained an optional "Recommended:" line, so the card's first option files exactly what the audit recommended. A small `--json` option on the comments command lets the step tell his reply from a loop's note.
