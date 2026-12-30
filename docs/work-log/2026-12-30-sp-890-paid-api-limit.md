## 2026-12-30 — Add a daily dollar limit on paid API spending

Before any lane can spend real money on a pay-per-use Claude key, something has
to say how much has been spent and whether more is allowed. The tracker now
does. It adds up the tokens every project's paid passes used, prices them from
Anthropic's list prices, and compares today's total with a new setting, **Daily
API Limit ($)**, $50 to start (Settings > Pipeline Controls > Paid API Key).

`npm run clickup -- paid-api-spend` gives a lane the answer in one line. When
the answer cannot be worked out the command fails, so a lane never spends on a
guess. The figures are estimates that lean high; the spend limit in the Claude
Console stays the real backstop.

This spends nothing and switches nothing on. SP-891 teaches the lanes to use
the key, and SP-892 adds the button. It was built by hand, ahead of its place in
the queue, because SP-891 cannot use the key without it.
