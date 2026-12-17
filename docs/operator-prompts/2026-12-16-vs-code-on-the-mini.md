## 2026-12-16: Reel Spinner's folder, and Claude Code on the Mini in VS Code

A thread run by hand from Spirality's folder on the MacBook. RS- is Reel
Spinner's queue.

1. > RS-14 asks me to open the reel-spinner folder, but I don't see a reel-spinner folder in WebApps. What am I missing?

   Led to: the answer that the folder was only on the Mini, at `~/WebApps/reel-spinner`, and that [RS-14](http://mac-mini.local:4180/t/RS-14), "Switch Reel Spinner over to its own app", also has steps that run on the MacBook. The four tickets it waits on were all Live.

2. > yes, clone it to the MacBook

   Led to: Reel Spinner's repository cloned to `~/WebApps/reel-spinner` on the MacBook, on `main`.

3. > Also, I don't have Claude Code on the mini set up in VS Code. Help me do that.

   Led to: the Remote - SSH extension installed in VS Code on the MacBook, and nine on-screen steps to connect to the Mini. Later, [SP-605](http://mac-mini.local:4180/t/SP-605), "Opening a Mini folder in the MacBook's VS Code is written down nowhere: add the steps and log the thread's prompts".

4. > I don't see any opcionts matching Remote-SSH: Connect to Host nor do I see an option to choose the mac-mini

   [pasted: a screenshot of VS Code's command box]

   Led to: the cause, that his window had been open since before the extension was installed and had not loaded it, and steps to reload the window. Those steps were wrong: they said to clear the box, which also removed the `>` that makes it search commands.

5. > You are giving terrible instructions. Here's what I see.

   [pasted: a screenshot of the same box reading "No matching results"]

   Led to: the session doing it instead of describing it. It opened the Mini's folder in VS Code from the command line and installed Claude Code on the Mini's side. A saved note: try on-screen steps or check them first, and do by command whatever can be done by command.

6. > I have done all that, but I still don't see a Claude icon within VS Code. I even restarted the app, but no sign.

   Led to: the finding, from the Mini's logs, that Claude Code was already running in that window. The icon he had been told to look for shows only while a file is open. He was given the command that opens Claude in a tab.

7. > I've got reel-spinner running on the mini in a VS Code window here on the macbook. So that's even better. So I think we're good on this thread. II'll pick it up over there on cc-reel-spinner.

   Led to: the decision to carry on RS-14 in a session on the Mini, opened from the MacBook's VS Code, and a saved note on how that connection works.

8. > /doc-it

   Led to: SP-605's pull request: the section [Working on the Mini from the MacBook's VS Code](../LOOP_ENGINEERING.md#working-on-the-mini-from-the-macbooks-vs-code) and this file.
