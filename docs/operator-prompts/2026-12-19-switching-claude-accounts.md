## 2026-12-19: Switching Claude accounts

1. > switching account on mac mini. How do I switch the mini from [removed: account name] to [removed: account name]?

   Led to: the answer that both accounts already have a stored token, so the loops move with one command, `bash scripts/claude_account_switch.sh <account>`, from any machine; the Mini's own Claude Code sign-in is separate (`/logout`, `/login`).

2. > Is this documented somewhere so I can easily make the switch later? So I suppose I need four separate commands:
   >
   > 1) switch to [removed: account name] on mini
   > 2) switch to [removed: account name] on mini
   > 3) switch to [removed: account name] on macbook
   > 4) switch to [removed: account name] on macbook

   Led to: the answer that it was only in [LOOP_ENGINEERING.md](../LOOP_ENGINEERING.md), and that there are two switches, not four: one Doppler switch for the loops, shared by every machine, and each machine's own sign-in.

3. > Yes, describe the updated switching process in it's own pod. Also, adjust the new automated switch to trigger when the current account reaches 97% useage rather than when it's exhausted.

   Led to: [SP-649](http://mac-mini.local:4180/t/SP-649), "Switching Claude accounts is spread across the engineering docs: give it a how-to of its own", which wrote [SWITCHING_CLAUDE_ACCOUNTS.md](../SWITCHING_CLAUDE_ACCOUNTS.md). The 97 percent cutoff needed no code: it is **Stop at Usage (%)** on the Settings page (SP-647), set per project, so it was left to Dane for Spirality and StarCaster; the other projects do not check usage at all (`usageLimitSleep` off).
