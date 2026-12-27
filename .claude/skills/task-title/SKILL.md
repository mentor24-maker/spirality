---
name: task-title
description: The one rule for writing a ticket title (fewer than 12 words, 5 to 10 preferred, imperative, data-rich). Read it before writing, keeping or changing any task title; loop-spec, loop-intake, loop-build, suggest-next and suggest-titles all follow it.
summary: One rule for every ticket title
about: >
  Every ticket title in every project is written to this one rule: fewer than
  twelve words (five to ten preferred), an instruction ("Do this to that in
  this place", or place first: "On Console, make red arrows diagonal"), every
  key word in and the most important first, never a description of the
  problem first. The loops and the
  Add Task box's suggestions all follow it, so the queue reads the same way
  throughout and takes the least effort to scan.
---

# Write a task title

A title is an instruction Dane could give out loud: **do this, to that, in
this place.** He scans a list of them; each must be understood at a glance.

## The rule

- **Fewer than 12 words, always; 5 to 10 words preferred.** Fewer than 5 is
  cryptic. Eleven is allowed only when cutting a word loses meaning.
- **Imperative: "Add this to that in this place".** The action is a verb
  (Add, Move, Show, Fix, Remove, Rename, Replace, Switch, Stop, Make).
- **Data-rich.** Every key word is in (the thing, the page, the control), and
  the most important come soonest. No filler words ("some", "various",
  "basically", "in order to").
- **A second accepted shape puts the place first:** "On Console, make red
  arrows diagonal". Use it when the page is what tells the reader most. The
  instruction still follows at once, and the comma is the only punctuation.
- **Screens and buttons by the names on the page**, in plain English a
  non-programmer reads at once; a path may be written "Reporting > Tasks by
  Day". Sentence case: only the first word and names take a capital.
- **Vague words fail:** "Tweaks to", "Updates to", "Changes to", "More",
  "Fix issues". Name the actual change.
- **Never opens with the problem**, a status, a project name or a noun phrase
  ("The filter bar...", "WaveCenter still...", "ClickUp migration").
- **No colon, no "so that", "because" or "when" clause, no full stop.** The
  why goes in the description, never in the title.

## Before and after

Action first:

| Wrong | Right |
| --- | --- |
| WaveCenter still runs on ClickUp: move it to the tracker | Move WaveCenter from ClickUp to the tracker |
| The Reporting page has no growth rate | Add a growth rate column to the Reporting page |
| Title suggestions come out long and problem-first, so I cannot scan them | Cap suggested ticket titles at ten words |
| Search box on the filter bar is hard to find | Move Search field to the same row as the filters |
| Tweaks to Tasks header | Keep the Tasks filter bar on one row at 1024 pixels wide |
| Claude account in use is not visible anywhere | Show the Claude account in use on the Reporting page |
| Color coding of task backgrounds | Remove color coding of task backgrounds in Live stage |

Place first (the page comes first, then the instruction):

| Wrong | Right |
| --- | --- |
| Red arrows on the Console look wrong | On Console, make red arrows diagonal |
| More Add Task tweaks | On Add Task form, remove extraneous instructions |
| Saved Videos has no way to see tags | On Saved Videos, add icon under Tags to pop up dialog |

## Checking a title

Count the words (under 12); read the first one (a verb, or "On <page>," then a verb?); look for a colon or a
clause that explains why. Any of those fails: rewrite, moving the why into the
description. A title that cannot be improved without changing the asker's
meaning stays as they wrote it.
