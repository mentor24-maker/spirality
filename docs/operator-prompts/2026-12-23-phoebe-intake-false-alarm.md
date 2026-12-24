## 2026-12-23: The false alarm from Phoebe's intake lane

A thread run by hand from Spirality's folder on the MacBook.

1. > What caused this alert I just received: [pasted: the alarm text saying Phoebe's loop-intake failed on the Mini with exit status 1 at 5:40 PM MT, with the first lines of its log]

   Led to: the finding that the pass had finished its work, and that the alarm came from our own hook, `scripts/hooks/door_from_spirality.cjs`: it changes a project lane's tracker commands after Claude's safety check has reviewed them, so the check sometimes refuses to run them and the pass exits 1. A second finding: the lane kept waking about every 30 minutes for CAS-335, "Add one line to the README.md at the top level of the Phoebe repository", a request it had already given up on. Two tickets were offered.

2. > yes, file both tickets

   Led to: [SP-725](http://mac-mini.local:4180/t/SP-725), "Stop the tracker hook rewriting commands after the safety check", and [SP-724](http://mac-mini.local:4180/t/SP-724), "Stop waking intake for tickets it already gave up on" (merged the same evening as [PR #627](https://github.com/mentor24-maker/spirality/pull/627)).

3. > /close-check

   Led to: a live check that SP-724 was working (the 7:14 PM pass was skipped without starting Claude) and SP-725 was in Building; and the finding that this thread was not in the prompt log yet.

4. > yes, write the prompt log and open the PR

   Led to: this file.
