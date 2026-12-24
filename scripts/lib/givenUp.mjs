/**
 * givenUp.mjs — would loop-intake's step 1 skip this ticket as given up?
 * (SP-724.) The same rule as the skill, so the no-AI work check can leave a
 * ticket alone that a Claude session would only skip:
 *
 *   - read the comments newest first and stop at the first one written by
 *     the operator (anything he wrote after a note answers it);
 *   - among the comments before that stop, the newest one written by a loop
 *     sign-in (machine kind) whose text starts `loop-intake GAVE UP:` or
 *     `loop-intake FAILED:` decides: GAVE UP is given up, FAILED is not;
 *   - none is not given up.
 *
 * A note typed by a person never counts, as a person's `PR opened:` line does
 * not. Every doubtful case keeps the ticket.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { isMachineAuthored, isOperatorAuthored } = require('../../lib/machineComment.js');

const NOTE_RE = /^\s*loop-intake (GAVE UP|FAILED):/i;

const dateOf = (c) => (Number.isFinite(Number(c?.date)) ? Number(c.date) : 0);

/** True when intake's newest loop note on these comments is GAVE UP and none of the operator's follows it. */
export function isGivenUp(comments, operatorId) {
  const newestFirst = (comments || []).slice().sort((a, b) => dateOf(b) - dateOf(a));
  for (const c of newestFirst) {
    if (isOperatorAuthored(c, operatorId)) return false;
    if (!isMachineAuthored(c)) continue;
    const m = NOTE_RE.exec(String(c.comment_text ?? ''));
    if (m) return m[1].toUpperCase() === 'GAVE UP';
  }
  return false;
}
