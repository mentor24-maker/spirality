#!/usr/bin/env node
/**
 * What went wrong on a pass that signed in with the paid Claude API key
 * (SP-891), read from the pass's last lines. Three failures pause paid passes
 * and nothing else: out of credit, a spend limit set in the Console, and a
 * refused key. None of them marks a plan account out, and none falls back to
 * another sign-in. The wording is Anthropic's error documentation's:
 *   credit      "Your credit balance is too low to access the Anthropic API"
 *   spend limit "You have reached your specified workspace API usage limits"
 *   refused     authentication_error / "invalid x-api-key" / "Invalid API key"
 *               (401) and permission_error (403)
 *
 *   node scripts/lib/paidApi.mjs classify <pass output file>
 * prints `none`, or `<kind> <seconds> <one plain sentence>`. It never prints
 * the file's text, so a key that leaked into the output cannot reach the log.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** How long a paid pass is paused for each failure, in seconds. */
export const PAID_PAUSE_SECONDS = { credit: 3600, 'spend-limit': 3600, refused: 3600 };

const RULES = [
  { kind: 'credit', re: /credit balance is too low/i, line: 'the paid API key is out of credit (Anthropic says the credit balance is too low); paid passes are paused until credit is added' },
  { kind: 'spend-limit', re: /reached your specified (workspace )?api usage limits?|workspace api usage limit/i, line: 'the paid API key has reached the spend limit set in the Anthropic Console; paid passes are paused' },
  { kind: 'refused', re: /invalid x-api-key|invalid api key|authentication_error|permission_error/i, line: 'Anthropic refused the paid API key (it is invalid, revoked or not allowed); paid passes are paused until it is replaced' },
];

/** Classify the tail of a pass's output; `{ kind: 'none' }` when it names none of the three. */
export function classifyPaidFailure(text) {
  const tail = String(text || '').split('\n').slice(-30).join('\n');
  for (const r of RULES) {
    if (r.re.test(tail)) return { kind: r.kind, seconds: PAID_PAUSE_SECONDS[r.kind], line: r.line };
  }
  return { kind: 'none' };
}

/** Is `value` a usable key? One word, so a paste gone wrong is never used. */
export const paidKeyUsable = (value) => typeof value === 'string' && value.length > 0 && !/\s/.test(value);

/** The first word of `paid-api-spend`'s answer; only the exact word `open` lets the key be used. */
export const paidSpendOpen = (answer) => String(answer || '').trim().split(/\s+/)[0] === 'open';

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, file] = process.argv.slice(2);
  if (cmd === 'classify') {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { text = ''; }
    const r = classifyPaidFailure(text);
    console.log(r.kind === 'none' ? 'none' : `${r.kind} ${r.seconds} ${r.line}`);
  } else {
    console.error('usage: paidApi.mjs classify <pass output file>');
    process.exit(2);
  }
}
