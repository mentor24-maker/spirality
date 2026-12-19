/**
 * The local model (SP-646): the tracker's short text jobs (title suggestions,
 * the weekly Top Five Developments) ask a model running on the MacBook first,
 * through Ollama's `/api/chat`, and fall back to the `claude -p` run when the
 * MacBook cannot answer. The call is a bare prompt (no Claude Code in front of
 * it), so a local model answers in seconds.
 *
 * Configuration comes from the environment when the tracker starts, never from
 * code: TRACKER_LOCAL_MODEL_URL (the address; unset means the model is never
 * asked), TRACKER_LOCAL_MODEL (the model's name) and
 * TRACKER_LOCAL_MODEL_TIMEOUT_MS (the whole attempt's limit, 20 seconds when
 * unset). docs/LOCAL_MODEL.md gives the MacBook side.
 *
 * `askLocalModel` refuses with a LocalModelError whose `reason` is one of
 * `not-configured`, `unreachable`, `too-slow` or `bad-answer`. `localFirst`
 * wraps one job: it tries the model, runs the job's own reader on the text,
 * and answers `{ value }` or `{ reason }`, logging nothing itself.
 */

export const LOCAL_URL_VAR = 'TRACKER_LOCAL_MODEL_URL';
export const LOCAL_MODEL_VAR = 'TRACKER_LOCAL_MODEL';
export const LOCAL_TIMEOUT_VAR = 'TRACKER_LOCAL_MODEL_TIMEOUT_MS';
/** The model asked when none is named. */
export const DEFAULT_MODEL = 'qwen3-coder:30b';
/** How long the whole local attempt may take. */
export const DEFAULT_TIMEOUT_MS = 20_000;

export class LocalModelError extends Error {
  constructor(reason, message) {
    super(message);
    this.name = 'LocalModelError';
    this.reason = reason;
  }
}

/** `{ url, model, timeoutMs }` from the environment, or null when no address is set. */
export function localModelConfig(env = process.env) {
  const url = String(env[LOCAL_URL_VAR] ?? '').trim().replace(/\/+$/, '');
  if (!url) return null;
  const model = String(env[LOCAL_MODEL_VAR] ?? '').trim() || DEFAULT_MODEL;
  const ms = Number(String(env[LOCAL_TIMEOUT_VAR] ?? '').trim());
  return { url, model, timeoutMs: Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_TIMEOUT_MS };
}

/**
 * Send `system` and `input` to the model and answer its text. `fetchImpl` is
 * for tests. The one time limit covers connecting and reading the answer.
 */
export async function askLocalModel({ system, input }, { config, fetchImpl = fetch } = {}) {
  if (!config?.url) throw new LocalModelError('not-configured', `no ${LOCAL_URL_VAR} is set.`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  try {
    let res;
    try {
      res = await fetchImpl(`${config.url}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: config.model, stream: false, messages: [{ role: 'system', content: system }, { role: 'user', content: input }] }),
        signal: controller.signal,
      });
    } catch (err) {
      if (controller.signal.aborted) throw new LocalModelError('too-slow', `the local model took longer than ${Math.round(config.timeoutMs / 1000)} seconds.`);
      throw new LocalModelError('unreachable', `the local model could not be reached (${err?.cause?.code ?? err?.code ?? err?.message ?? 'failed'}).`);
    }
    if (res.status !== 200) throw new LocalModelError('unreachable', `the local model answered ${res.status}.`);
    let text;
    try {
      text = (await res.json())?.message?.content;
    } catch (err) {
      if (controller.signal.aborted) throw new LocalModelError('too-slow', `the local model took longer than ${Math.round(config.timeoutMs / 1000)} seconds.`);
      throw new LocalModelError('bad-answer', 'the local model answered something that is not JSON.');
    }
    if (typeof text !== 'string' || !text.trim()) throw new LocalModelError('bad-answer', 'the local model answered nothing.');
    return text;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Try the local model for one job: `read` is the job's own reader (it throws
 * on a bad answer). Answers `{ value, model }` on success, else `{ reason,
 * message }` (`not-configured` when no model is set up).
 */
export async function localFirst({ system, input, read }, { config, fetchImpl } = {}) {
  if (!config?.url) return { reason: 'not-configured', message: `no ${LOCAL_URL_VAR} is set.` };
  try {
    const text = await askLocalModel({ system, input }, { config, fetchImpl });
    try {
      return { value: read(text), model: config.model };
    } catch (err) {
      return { reason: 'bad-answer', message: err?.message ?? 'the answer could not be read.' };
    }
  } catch (err) {
    if (err instanceof LocalModelError) return { reason: err.reason, message: err.message };
    return { reason: 'unreachable', message: err?.message ?? 'failed' };
  }
}

/** The one log line a run writes naming who answered. */
export function answeredLine(job, attempt) {
  return attempt.value !== undefined
    ? `${job}: answered by local ${attempt.model}`
    : `${job}: answered by claude (local: ${attempt.reason})`;
}
