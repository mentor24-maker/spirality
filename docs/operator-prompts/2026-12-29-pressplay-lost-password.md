## 2026-12-29: PressPlay's lost password link and confirmation email

1. > The PressPlay registration form at https://app.pressplay.today/login did not send me a confirmation email when I registered. Now it doesn't recognize me on a login, but if I try to register again, it says I'm already registered. There is already a partial ticket for this: PP-140. Expand that and fast-track it.

   Led to: the finding that the registration had made no account, because the email already had one, so the password typed was never saved; and that no confirmation email was sent to anyone, by design (PP-60, "User Registration and Login"). [PP-140](http://mac-mini.local:4180/t/PP-140), "Add Lost Password link on login page", given a full spec and queued at high priority without the usual "go". Built as [PressPlay PR #135](https://github.com/mentor24-maker/pressplay/pull/135) and merged the same day.

2. > file the confirmation email as a separate ticket

   Led to: [PP-141](http://mac-mini.local:4180/t/PP-141), "Send a confirmation email when a player registers". Dane chose on the ticket to keep instant sign-up and send an email as well. Built as [PressPlay PR #136](https://github.com/mentor24-maker/pressplay/pull/136) and merged the same day.

3. > /close-check

   Led to: the finding that both tickets were Live while the settings their emails depend on were on no open ticket, and that this thread's prompts were not logged.

4. > yes

   [To: file a PressPlay setup ticket and open the Spirality pull request with these prompts?]

   Led to: [PP-142](http://mac-mini.local:4180/t/PP-142), "Set up PressPlay's reset and confirmation emails and test live", waiting on Dane because the steps need his logins; [SP-875](http://mac-mini.local:4180/t/SP-875), "Log the prompts from the PressPlay lost password thread"; and this file.
