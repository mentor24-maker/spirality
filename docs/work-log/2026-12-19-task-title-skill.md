## 2026-12-19 — Ticket Title Skill (#568)

Ticket titles kept coming out long and problem-first. There is now one short
instruction sheet for writing them (5 to 10 words, start with a verb, say what
to do and where, leave the why for the description). The spec, intake and
build steps and the two suggestion tools all point at that one sheet instead of
each keeping their own wording, and the Add Task box's five suggestions are
given the sheet's text every time they run. A test checks that none of them
drifts away from it.

Review found the build, intake and spec steps named the sheet by a path that
only exists in Spirality's own folder, so a project's pass could not open it.
They now name it relative to their own skill folder, which every project's pass
can reach.

Second send-back: the Add Task box still sometimes showed titles of 11 or 12
words, because the rule was only stated, not enforced. The suggester now asks
the model for eight titles and keeps the first five that run 5 to 10 words (if
fewer than five do, it fills from the ones closest to the limit). The
suggest-next skill no longer names a file path it cannot read; it carries the
short rule inline.
