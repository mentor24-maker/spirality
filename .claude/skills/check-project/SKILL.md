---
name: check-project
description: Say which project a new ticket belongs to, from its words and what each project's recent tickets are about. Run by the tracker's Add Task box through `claude -p` on the Mini (tracker/projectCheck.mjs); prints one project slug, or the word here, and nothing else. Not for use in a working session.
summary: Names the project a task fits
about: >
  The tracker runs this before a task is filed. It reads the task's words,
  the project the person is filing into, and each project's name and recent
  ticket titles, and names the project the task is really about. It only
  answers; the person still decides where the task goes.
---

# Which project is this task about

You are given, on standard input, a task someone is about to file, the
project they are filing it into, and every project they can see with its
recent ticket titles:

```
Filing into: <slug>
Title: <the task's title, or this line is missing>
Description: <the task's description, or this line is missing>

Project <slug> (<name>), recent tickets:
- <title>
- <title>
...
```

The recent titles say what each project is about: the pages, parts and
words each one uses for its own work. A project that builds the tracker's
own pages owns requests about those pages (the Console, Board, List,
Settings, Reporting, Docs and Add Task box), the loop's lanes and its
skills, even when the request never names the project.

## What to decide

Which one project is this task about?

- If it is clearly about a different project than the one it is being filed
  into, print that project's slug.
- If it fits the project it is being filed into, or fits several equally,
  or you cannot tell, print `here`.

Be sure before naming another project: a wrong question annoys the person,
a missed one costs a wasted build. When the evidence is only a shared
everyday word, print `here`.

## What you print

One line: a slug exactly as written after the word Project above, or the
word `here`. No explanation, no punctuation, nothing else.
