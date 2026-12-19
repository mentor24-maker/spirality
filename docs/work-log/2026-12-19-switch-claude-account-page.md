## 2026-12-19 — Switching the loops' Claude account takes a Terminal command: show the account in use on the Reporting page and add a control to switch it (#563)

The Reporting > API Usage page now says which Claude account the loops are
using, and Dane (the project's operator) can switch them to another account
that already has a stored token, with one button and no Terminal command.

The tracker writes the switch to Doppler through its own, separate write
token, reads it back, and only then shows the new account. It also wakes the
three lanes so a pause caused by the old account's limit lifts at once. If the
account has no stored token, Doppler refuses, or the read-back differs, the
page says so and keeps showing the old account. No token is ever shown. Anyone
else gets a refusal. Until Dane saves a write token file, the page shows the
account and says the control is off.
