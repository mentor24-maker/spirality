## 2026-12-24 — List Dane's onboarding steps as links on the setup page (order fix)

Review found two pairs of rows in "Your Steps" listed in the wrong order: at the
database and hosting steps the wizard asks for the cost approval first, but the
list showed the keys rerun and the live site's settings first. That made a step
he had not done read "done". The rows now follow the wizard's order, and a test
reads the wizard's own source to keep them there.
