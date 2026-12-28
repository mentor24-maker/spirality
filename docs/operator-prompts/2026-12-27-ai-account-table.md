## 2026-12-27: AI Account table on Settings

1. > The UX for the Settings > Claude Account is confusing. First, rename it to AI Account, as eventually I'll be adding other models. Under that main heading, display a subheading titles "Currently running on: <current account> (in format: Model | Account name
   >
   > Under that, another subheading: Accounts
   > Under that is a listing of all the available accounts. Today that is:
   >
   > Anthropic | [removed: account name]
   > Anthropic | [removed: account name]
   >
   > Put them in a CRUD table. The leftmost column is radio selectors with the current model selected. At the bottom of the table on the left is a button labeled 'Switch to:'.
   >
   > Include in the CRUD table all relevant information available about quota and usage. Include action icons Delete, Edit, Clone.
   >
   > Adding a new account still takes claude setup-token and bash scripts/claude_token_to_doppler.sh on the Mini. Hand-run sessions keep their own sign-ins. Let's try to move as much or all of that to a UX in this page.

   Led to: [SP-798](http://mac-mini.local:4180/t/SP-798), "Manage AI accounts from a table on the Settings page", built in this thread. Adding an account moved to the page in full; a computer's own sign-in stays on that computer, and the page gives the command.

2. > merge PR #699 once review passes

   Led to: nothing left to merge. Review had passed it, and Dane's `merge` on SP-798 had already had the relay merge [#699](https://github.com/mentor24-maker/spirality/pull/699), "Manage AI accounts from a table on the Settings page"; the ticket was Live. He was told a sign-in with a real Claude account was still untried.

3. > /doc-it

   Led to: [SP-821](http://mac-mini.local:4180/t/SP-821), "Document the AI Account thread's prompts and first sign-in check", which adds prompts 2 and 3 here and two notes to [SWITCHING_CLAUDE_ACCOUNTS.md](../SWITCHING_CLAUDE_ACCOUNTS.md), section 4.
