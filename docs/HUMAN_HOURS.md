# How Human Hours Are Estimated

Human Hours is the Reporting page's count of how much human programmer work the loops did. Several other figures are built on it, so this page says how it is made and how far it can be trusted.

## What the Build Loop Does Today

- When a build pass opens a pull request, it records one number on the ticket's `PR opened:` comment: `--human-hours <N>`, in whole or half hours, more than 0 and at most 200. Anything else is refused and nothing is written.
- With the number goes one line of reason, starting `Why that estimate:`, naming what drove it.
- The number is the hours an experienced programmer **new to this code** would take to read the ticket, find their way around the files, make the change, write the tests and get it through review. It is not how long the AI took.
- On a reworked ticket, only the newest `PR opened:` comment counts, so the estimate covers the whole pull request as it now stands.
- Tasks with no estimate (everything finished before 2026-11-01, when this began) are left out of the total and counted separately, as Tasks with an Estimate.

The rule is in `.claude/skills/loop-build/SKILL.md` (step 7) and the code that checks and reads it is `lib/humanHours.js`.

## What Depends on It

- **Human Hours** itself, and the Human Hours section of the Reporting page.
- **FT Coders**: the hours divided by the days in the timeframe (five of every seven counted as work days) and by 8 hours a day.
- **Human Hours / Feature**: the hours divided by the features completed.
- **Cost / Hour**: the monthly cost per day divided by the Human Hours done per day.

## How Sound Is It?

**It has not been validated.** Each number is one judgment made by the same AI session that did the work. It has never been compared with a real programmer's time or estimate. The main ways it could be off:

- **No calibration.** Nothing checks that "6 hours" from one pass means the same as "6 hours" from another, or from a human.
- **The builder judges its own work.** A session that has just finished a change may see it as easier or harder than a newcomer would.
- **The reason is not checked.** Nobody reads the `Why that estimate:` lines against their pull requests.

Treat the figures as a rough scale, good for seeing a trend, not as a measurement.

## How It Could Be Validated

This is a proposal; nothing here has been done.

1. **A cheap first check.** Read a sample of the `Why that estimate:` lines against their pull requests and see whether the reasons hold up.
2. **A blind comparison.** Pick about ten finished tasks of mixed size. Have a human programmer (or Dane) estimate each from the ticket and the pull request without seeing the recorded number, then compare. A steady ratio could be used to correct the figures; scatter would mean the estimate is not reliable.

If Dane wants either run, it is its own ticket.
