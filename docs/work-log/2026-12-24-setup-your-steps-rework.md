## 2026-12-24 — List Dane's onboarding steps as links on the setup page (review fixes)

Review found that three stops the setup wizard raises for Dane were not
tied to any row of "Your Steps", so nothing showed as waiting, or finished
steps showed as not reached. The list now has rows for the database-keys
rerun in a Terminal, the live site's missing settings on Vercel, and answers
still missing at the database or hosting step. Every stop marks exactly one
row, and a test reads the wizard's own source to check that.
