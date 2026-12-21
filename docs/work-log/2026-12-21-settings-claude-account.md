## 2026-12-21 — Move the Claude account switch to Settings

Dane switches the Claude account the pipeline signs in with from the
Settings page now: Pipeline Controls opens with a **Claude Account** section
that names the account in use (read back from Doppler), lists the stored
accounts and, for the operator, offers **Switch Account**. Before, the control
sat on Reporting > API Usage, where nobody looks for it. That page still shows
**Account in Use**, now read-only, with a line pointing to Settings.

Nothing about the switch itself changed: it still refuses an account with no
stored token, writes the setting, reads it back, wakes the three lanes and
shows the new account only after the read-back. With no Doppler write token
the section says the switch is off and links to the one-time setup.
The drawing and the submit code live in one place each, and both docs that
described the old location now name Settings.
