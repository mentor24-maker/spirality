#!/usr/bin/env node
/**
 * What went wrong on a pass that signed in with the paid Claude API key
 * (SP-891), read from the pass's last lines. Three failures pause paid passes
 * and nothing else: out of credit, a spend limit set in the Console, and a
 * refused key. None of them marks a plan account out, and none falls back to
 * another sign-in. Claude Code prints the message, often after `API Error:
 * <status>`, and not the error's type, so both are read. The wording is
 * Anthropic's error documentation's and Claude Code's own:
 *   credit      "Your credit balance is too low to access the Anthropic API",
 *               "Credit balance too low", and a billing or payment problem (402)
 *   spend limit "You have reached your specified (workspace) API usage limits",
 *               and the monthly cap Anthropic sets ("You have reached your API
 *               usage limits: ... monthly API usage threshold")
 *   refused     a key that is invalid or revoked (401), not allowed (403), or
 *               whose organization is disabled. A 403 from the network, before
 *               the request reached Anthropic, says nothing about the key.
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
  { kind: 'credit', re: /credit balance (is )?too low/i, line: 'the paid API key is out of credit (Anthropic says the credit balance is too low); paid passes are paused until credit is added' },
  { kind: 'credit', re: /API Error: 402\b|billing_error|issue with your billing or payment information/i, line: "Anthropic reports a billing or payment problem on the paid API key's organization; paid passes are paused until it is fixed in the Anthropic Console" },
  { kind: 'spend-limit', re: /reached your (specified )?(workspace )?api usage limits?|workspace api usage limit|monthly api usage threshold|hit your [a-z'’ ]{0,30}spend limit/i, line: 'the paid API key has reached a spend limit (set in the Anthropic Console, or the monthly cap Anthropic sets); paid passes are paused' },
  { kind: 'refused', re: /invalid x-api-key|invalid api key|authentication_error|permission_error|invalid authentication credentials|api key does not have permission|organization has been disabled|disabled organization|disabled api key authentication|API Error: 40[13]\b(?!.*(blocked before it reached|network policy))/i, line: 'Anthropic refused the paid API key (it is invalid, revoked, not allowed, or its organization is disabled); paid passes are paused until that is put right' },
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

// Real paths on both sides: a folder reached through a symlink (macOS's /tmp and /var) still runs.
const realOf = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
if (process.argv[1] && realOf(process.argv[1]) === realOf(fileURLToPath(import.meta.url))) {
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
