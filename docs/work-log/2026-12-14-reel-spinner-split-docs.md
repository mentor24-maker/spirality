## 2026-12-14 — Write down how Reel Spinner was split out of StarCaster

Reel Spinner, the video pipeline built inside StarCaster, became a project of
its own on Dane's decision: its own repository, queue, Vercel app and
database. This writes down how that was planned, so the next split does not
start from nothing. A new page tells the story: the order the tickets went in
(a list of everything it uses first, then the move one layer at a time, then
the switch, then the clean-up in StarCaster), the places it held up, and what
was learned about Supabase's billing and its limit of two free projects per
login. The onboarding checklist gains two short sections: how to cut a split
into tickets, and a rule to read what is already set up before asking Dane to
make anything. The thread's prompts are logged. No code changed.
