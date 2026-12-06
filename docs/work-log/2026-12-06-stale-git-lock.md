## 2026-12-06 — A crashed git process's leftover lock stops the relay updating a project's checkout until a person deletes it: clear a stale lock and retry (#443)

When git crashes it can leave a small empty file, `.git/index.lock`, that says "I am busy". Nothing removes it, and every later attempt to bring a project's checkout up to date is refused. That happened to Cassidy's checkout at 7:32 AM on 12/6 and stayed that way until a person deleted the file.

Now the relay and the lane runners look at that file just before they update. If it is empty, more than ten minutes old, no git process is running in that folder and nothing in the folder has been changed by hand, they delete it, write one line in the log saying so, and carry on updating. If any of those is not true they leave it alone and say which one, so the existing "could not update" warning still goes out. Only that one file is ever touched.
