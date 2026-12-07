## 2026-12-07 — List "SQL waiting for you" in /my-move while database files are waiting (#460)

Database files that only Dane can run were listed on a standing ticket nobody
opens. `/my-move` ("what's waiting on me?") now reads that ticket and lists the
files in the order to run them, or says plainly that it could not tell.

The file changed here is a copy: the command Dane runs lives on the MacBook, so
it has to be installed there (the command is in the pull request).
