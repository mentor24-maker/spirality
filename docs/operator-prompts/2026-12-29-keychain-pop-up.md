## 2026-12-29: Keychain pop-up on the MacBook

1. > What's going on here?

   [With a screenshot: macOS asking "Are you sure you want to reset your keychain?" over a "Keychain Not Found" box.]

   Led to: the advice to click Cancel and never Reset, and a likely cause. Another thread was testing the pipeline time-lapse script with a temporary folder in place of the home folder. The hidden copies of Chrome it opened looked for a keychain there and found none. The real keychain was intact.

2. > I clicked Cancel on both boxes

   Led to: a second check, which found the keychain unchanged and the test still running.

3. > add the mock keychain flag to render.mjs yourself... still valid?

   Led to: no change. `--use-mock-keychain`, which keeps Chrome away from the Mac's keychain, was already in the film script, which is kept on the MacBook and not in this repository.

4. > /close-check

   Led to: the finding that this thread's prompts were not logged and the lesson was not written down, and the offer to save both.

5. > yes

   Led to: [SP-876](http://mac-mini.local:4180/t/SP-876), "Log the prompts from the keychain pop-up thread", which adds this file, and a saved memory on the cause of the pop-up.
