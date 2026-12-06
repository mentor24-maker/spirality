## 2026-12-05 — A question card offered "reply A to merge" but the relay sent the ticket back to Rework: a choice that means merge must work as a merge (#433)

Dane answered "A" ("merge as is") on a review question card and the system read it as a note for the builder, so a finished ticket went back into a build pass. A bare letter was never a merge word.

Now a card that offers merging as a lettered choice must say which letter merges, on its own line (`Merge choice: A`). The tool that posts cards refuses a card that offers a merge without that line, names a letter it does not have, or belongs to a ticket with no pull request. When Dane's own reply is that letter (or a merge phrase), the relay runs the same merge steps as on Ready to launch, every safety check included. If a check refuses, the ticket stays where it is with one explanation under his reply, and it is never sent back to Rework. A merge word on a card that offered no merge changes nothing and gets one reply saying so.

Review round 4: the "Merge choice:" line is now refused anywhere but the ask part of a card, by the same check on both the checker and the tool that posts cards, and the relay reads the letter only from the ask banner at the bottom of the posted card, so Dane's own quoted words or the background text can never name the merge letter.
