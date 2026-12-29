# Spirality — rules for every agent session

Read this file first, then [docs/LOOP_ENGINEERING.md](docs/LOOP_ENGINEERING.md).
Every prompt Dane gives a hand-run thread is logged, word for word, in
[docs/operator-prompts/](docs/operator-prompts/), one file per thread
([docs/OPERATOR_PROMPTS.md](docs/OPERATOR_PROMPTS.md) says how).
The rules that earned their place, each with its incident, are
[docs/DOCTRINE.md](docs/DOCTRINE.md); code cites them by number
(`DOCTRINE 3.11`). Any change to the words or look of the tracker page follows
[docs/UI_DOCTRINE.md](docs/UI_DOCTRINE.md): StarCaster's conventions, one look
for every Alphire project, and Title Case for buttons, headings and labels.

**This repository is public.** Never commit a key, password, token or `.env`
file. Keys live in Doppler (project `spirality`).

## What we are building

Alphire Spirality is the AI development system: the one loop that builds
StarCaster, WaveCenter and Spirality itself. Before it, StarCaster and
WaveCenter each ran their own copy of the same loop (StarCaster's was ~50,000
lines grown over three months of incidents; WaveCenter's a 1,700-line seed
copy), and lessons learned in one did not reach the other. Spirality ends that:

1. **One contract.** The ClickUp statuses, who owns each, the comment markers,
   the operator card, the merge phrases and what "waiting on Dane" means,
   written once, in `docs/LOOP_CONTRACT.md`, and linked from every project.
2. **One package.** The pure decision modules (statuses, trail, machine stamp,
   operator card, waiting verdict, merge-on-comment, conflict work, pacing),
   then the ClickUp door, the runners and the watchdogs, then the skills and
   hooks, each parameterised by a **project config** object: workspace, space,
   Loop Queue list, operator id, machine user id, GitHub repo, Doppler project,
   launchd label prefix, log folder, merge phrases, governance paths.
3. **Loop code lives only in Spirality.** A project provides a manifest
   (`spirality.project.json`), `npm run verify`, optional application checks and
   its own rules for agents, and nothing else; Spirality's lanes run from
   this repository against the project's. A change reaches Spirality's own
   lanes first and each project after it, so it can never reach every project
   at once unchecked. See [docs/INTEGRATION.md](docs/INTEGRATION.md) (Dane,
   SP-261, 2026-11-12). A new project gets no copy of the loop (SP-273); the
   projects set up before then still carry a wizard copy until their own
   queues remove it (`docs/ONBOARDING_A_PROJECT.md`, gap 1).

The full analysis and the five-phase plan are on the WaveCenter ticket that
created this repository (86bcgm97x) and in `docs/PLAN.md`.

Spirality is the first consumer of itself: this repository runs the seed loop
copied from WaveCenter on 2026-10-11, and its own loops do the extraction.

## How to work with Dane

The same as WaveCenter, because they were learned the hard way:

- **Plain language, always.** Explain a technical term the first time it
  matters.
- **Coach in the moment, kindly.** When Dane is about to do something risky,
  say so in one sentence and offer the safer step.
- **Agent sessions run the commands, not Dane.** Hand something to him only
  for a **real secret value**, a **billing screen**, a **browser login**, or
  a **decision that is genuinely his**, and say which.
- **An agent session is never a "person".**
- **Housekeeping is silent.**
- **Show, don't just tell.** Paste what matters; test steps are a link or an
  exact command plus what he should see.
- **Times in Mountain time**, never UTC.
- **Name tickets by their exact title.**
- **"Done" means verified.**

## Where the work is tracked

Every piece of work on this repository is a ticket in the **Spirality**
project of **the tracker**, the ticket system that runs on the Mini
(`http://mac-mini.local:4180`, ids like `SP-12`). Every project's queue is
its own project in the same tracker: StarCaster's tickets are `SC-`,
WaveCenter's are `WC-`, and each project's `spirality.project.json` says so
(`"tracker": "api"`). The ClickUp lists they all came from (Spirality's Loop
Queue `901418065068`, StarCaster's `901418546619`, WaveCenter's
`901422159126`) are kept read-only as the record of what came before; nothing
reads from or writes to them (`docs/TRACKER_MVP.md`). Work for a project goes
in that project's queue, substrate work goes here, never mixed.

- Every ticket touch goes through `npm run clickup -- <command>`. The name
  stayed: it talks to whichever tracker `spirality.project.json` names, and
  Doppler supplies the token. Never the claude.ai connector. A session
  started by hand signs in as `hand-run`, never as Dane.
- A pull request's title is the ticket's name, byte for byte, and its body
  carries the ticket link (`pr-opened` prints the exact line it accepts). `npm run verify` is the definition of done; CI runs
  it on every pull request.
- Two statuses are Dane's: `Needs your input` and `Ready to launch`. Only
  `ask` may set them, and no loop takes a ticket back out of them.

## Engineering rules

1. **`main` never deploys unchecked.** Branches, pull requests, a green
   `verify` check, Dane's word.
2. **Nothing project-specific is hard-coded in substrate code.** Every id,
   name, path and phrase that differs between projects comes from the project
   config. A literal list id in a module is a bug.
3. **Move, don't rewrite.** StarCaster's modules come across with their tests;
   behaviour changes are separate tickets.
4. **Secret keys never reach the repository or a log.**
5. **Every write to the tracker is read back.**
6. **A step that fails says so.** Never a success line over a failed write.
7. **One topic, one folder.** A separate git worktree per thread.
8. **Standard tooling only.** Plain Node, bash and launchd; no host-specific
   features, so the loop runs on any Mac and could run elsewhere.
9. **Spirality's own work stays near 25 percent of the weekly quota.**
   Substrate work is reactive: a fix for something that actually broke, with
   the alarm that would have caught it. One exception: one audit of Spirality
   a month is allowed ("audit" is the newer name for a bug hunt). It reads
   only what changed since the last audit, counts inside the cap below, and
   Dane picks which findings become tickets. A deep audit of Spirality runs
   only when Dane asks for one. Speculative hardening and any other
   review-style hunt stay barred; the rest of the quota goes to the projects,
   which also surface the next real platform bugs. Dane set this on SP-530,
   "Spirality's own work has no quota limit: add a rule capping it at about 10
   to 15 percent of the weekly quota, for fixes to real incidents only"
   (2026-12-06). Dane raised the cap to about 25 percent on SP-543
   (2026-12-07). Dane allowed the monthly audit on SP-848, "Allow a monthly
   audit of Spirality in engineering rule 9" (2026-12-28); the cap did not
   change. The percentage is an estimate, not a measurement.
