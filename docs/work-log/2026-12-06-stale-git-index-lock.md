## 2026-12-06 — A crashed git process's leftover lock stops the relay updating a project's checkout until a person deletes it: clear a stale lock and retry (#442)

When git crashes it can leave a small marker file behind (`.git/index.lock`)
that says "someone is working here". Nothing ever removes it, and git refuses
to update the folder while it exists. On 12/6 that kept Phoebe's relay on old
code for hours until a person deleted the file by hand.

Now the relay and the lane runners look at that file just before they update
the folder. If it is empty, more than ten minutes old, and no git program is
running in that folder, they delete it, write one line in the log saying so,
and carry on with the update. If any of those is not true they leave it alone,
say why, and the existing "could not update" alarm still fires.
