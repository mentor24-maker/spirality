/**
 * Which project a new task belongs to, asked of Claude (SP-670): the Add Task
 * box's check before it files. The word check (tracker/projectGuess.mjs)
 * only catches a request that names the other project; a five-word title
 * such as "Include Add Task bar in Tasks > Console" never does. This run is
 * given each visible project's name and its newest ticket titles, which say
 * what the project is, and answers one slug, or `here`.
 *
 * Same machinery as the title suggestions (tracker/titleSuggest.mjs): `claude
 * -p`, no tools, the long-lived sign-in, started in the system's temporary
 * folder, the person's words on standard input only. The skill
 * .claude/skills/check-project/SKILL.md is the prompt.
 *
 * `askProject` never throws: it answers `{ slug }` (a project the caller may
 * see, other than the one filed into), `{ here: true }`, or `{ failed: why }`
 * so the caller falls back to the word check.
 */
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { claudeArgs, claudeEnv, hideToken, skillPrompt } from './titleSuggest.mjs';

/** About how long the run may take: filing never waits longer. */
export const CHECK_TIME_LIMIT_MS = 20_000;
/** How many of a project's newest ticket titles go in. */
export const TITLES_PER_PROJECT = 40;
/** The longest piece of the request's description that goes in. */
export const MAX_DESCRIPTION = 2000;
export const SKILL_FILE = fileURLToPath(new URL('../.claude/skills/check-project/SKILL.md', import.meta.url));

const MAX_OUTPUT = 16 * 1024;

/** What the run reads on standard input. `projects` is [{ slug, name, tickets: [{ name, createdAt? }] }]. */
export function checkInput({ name, description }, filingInto, projects) {
  const lines = [`Filing into: ${filingInto}`];
  if (String(name ?? '').trim()) lines.push(`Title: ${String(name).trim()}`);
  if (String(description ?? '').trim()) lines.push(`Description: ${String(description).trim().slice(0, MAX_DESCRIPTION)}`);
  for (const p of projects) {
    lines.push('', `Project ${p.slug} (${p.name}), recent tickets:`);
    const newest = [...p.tickets].reverse().slice(0, TITLES_PER_PROJECT);
    for (const t of newest) lines.push(`- ${String(t.name).replace(/\s+/g, ' ').trim()}`);
  }
  return `${lines.join('\n')}\n`;
}

/** `{ slug }`, `{ here: true }` or `{ failed }` from the run's text and the slugs the caller may see. */
export function readAnswer(text, filingInto, slugs) {
  const word = String(text ?? '').trim().split(/\r?\n/).filter(Boolean).pop()?.trim().replace(/^[`"'*\s]+|[`"'*.\s]+$/g, '') ?? '';
  if (!word) return { failed: 'an empty answer' };
  if (word.toLowerCase() === 'here') return { here: true };
  if (word === filingInto) return { here: true };
  if (slugs.includes(word)) return { slug: word };
  return { failed: `an answer that names no visible project (${word.slice(0, 40)})` };
}

export async function askProject({ name, description }, filingInto, projects, { command = 'claude', timeoutMs = CHECK_TIME_LIMIT_MS, token = null, run = spawn, skillFile = SKILL_FILE } = {}) {
  let prompt;
  try { prompt = skillPrompt(skillFile); } catch (e) { return { failed: `the check-project skill could not be read (${e.message})` }; }
  const slugs = projects.map((p) => p.slug);
  return new Promise((resolve) => {
    let settled = false;
    let out = '';
    let err = '';
    let timer = null;
    const finish = (v) => { if (settled) return; settled = true; clearTimeout(timer); resolve(v); };
    let child;
    try {
      child = run(command, claudeArgs(prompt), { cwd: tmpdir(), stdio: ['pipe', 'pipe', 'pipe'], ...(token ? { env: claudeEnv(token) } : {}) });
    } catch (e) { finish({ failed: `could not start (${e?.message ?? e})` }); return; }
    timer = setTimeout(() => {
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 2000).unref();
      finish({ failed: `took longer than ${Math.round(timeoutMs / 1000)} seconds` });
    }, timeoutMs);
    child.on('error', (e) => finish({ failed: e?.code === 'ENOENT' ? `no "${command}" command` : `could not start (${e?.message ?? e})` }));
    child.stdout.on('data', (c) => { if (out.length < MAX_OUTPUT) out += c; });
    child.stderr.on('data', (c) => { if (err.length < MAX_OUTPUT) err += c; });
    child.on('close', (code, signal) => {
      if (code !== 0) {
        const why = hideToken(err, token).trim().split(/\r?\n/).filter(Boolean).pop();
        finish({ failed: `stopped with ${code == null ? `signal ${signal}` : `exit ${code}`}${why ? ` (${why.slice(0, 120)})` : ''}` });
        return;
      }
      finish(readAnswer(hideToken(out, token), filingInto, slugs));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(checkInput({ name, description }, filingInto, projects));
  });
}
