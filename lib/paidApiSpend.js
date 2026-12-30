/**
 * What the paid Claude API key has spent, in estimated dollars, and whether
 * more is allowed today (SP-890).
 *
 * A pass on the pay-per-use key is recorded on the API Usage report under the
 * reserved account name `paid_api`. This turns those rows' tokens into
 * dollars at Anthropic's list prices and compares today's total with the
 * Daily API Limit ($) on the Settings page. Pure: the tracker reads the rows,
 * the setting and the clock (tracker/pageData.mjs paidApiSpendOf).
 *
 * It is an estimate, not Anthropic's bill, and it leans high wherever the
 * rows leave a doubt:
 *   - every cache write is priced at the one-hour rate, the dearer of the
 *     two, because a row does not say which applied;
 *   - Haiku 5.5 is priced at its rate for prompts over 100,000 tokens,
 *     because a row does not say how long each prompt was;
 *   - a model missing from the table is priced at the dearest rate in it,
 *     and named in the answer;
 *   - a part of a cent counts as a whole one.
 * Not counted, because a row does not carry it: web searches ($10 per 1,000)
 * and fast mode. The spend limit set in the Claude Console is the backstop.
 *
 * Days and months are Mountain time.
 */

/** The account name paid passes are recorded under. */
const PAID_API_ACCOUNT = 'paid_api';

/** The setting: whole dollars a day, over every project. 0 means no paid use. */
const LIMIT_KEY = 'paid-api.daily-limit';
const DEFAULT_LIMIT = 50;
const LIMIT_RANGE = Object.freeze({ min: 0, max: 1000 });

/** The day the prices below were read, and where. */
const PRICES_READ_ON = '2026-12-30';
const PRICES_FROM = 'https://platform.claude.com/docs/en/about-claude/pricing';

const price = (input, output, cacheWrite, cacheRead) => Object.freeze({ input, output, cacheWrite, cacheRead });

/** Dollars per million tokens. `cacheWrite` is the one-hour rate. */
const PRICES = Object.freeze({
  'claude-fable-5-2': price(8, 40, 16, 0.2),
  'claude-fable-5-1': price(10, 50, 20, 0.25),
  'claude-fable-5': price(10, 50, 20, 1),
  'claude-opus-5-6': price(4, 20, 8, 0.2),
  'claude-opus-5-5': price(4, 20, 8, 0.2),
  'claude-opus-5': price(5, 25, 10, 0.5),
  'claude-opus-4-8': price(5, 25, 10, 0.5),
  'claude-opus-4-7': price(5, 25, 10, 0.5),
  'claude-opus-4-6': price(5, 25, 10, 0.5),
  'claude-opus-4-5': price(5, 25, 10, 0.5),
  'claude-sonnet-5-6': price(2, 10, 4, 0.1),
  'claude-sonnet-5-5': price(2, 10, 4, 0.1),
  'claude-sonnet-5': price(2, 10, 4, 0.2),
  'claude-sonnet-4-6': price(3, 15, 6, 0.3),
  'claude-haiku-5-5': price(0.5, 2.5, 1, 0.05),
  'claude-haiku-4-5': price(1, 5, 2, 0.1),
});

const KINDS = Object.freeze(['input', 'output', 'cacheWrite', 'cacheRead']);

/** The dearest rate in the table for each kind of token: what an unknown model costs. */
const DEAREST = Object.freeze(Object.fromEntries(KINDS.map((k) => [k, Math.max(...Object.values(PRICES).map((p) => p[k]))])));

/** A model id as the table spells it: no release date on the end, no "[1m]" mark. */
function modelKey(model) {
  return String(model ?? '').trim().toLowerCase().replace(/\[[^\]]*\]$/, '').replace(/-20[0-9]{6}$/, '');
}

/** A model's prices, and whether the table knows it. */
function priceOf(model) {
  const key = modelKey(model);
  return Object.hasOwn(PRICES, key) ? { known: true, rates: PRICES[key] } : { known: false, rates: DEAREST };
}

/**
 * `rows` (`{ model, input, output, cacheWrite, cacheRead }`) in whole cents,
 * a part of a cent rounded up, with the models the table does not know.
 * Added up in billionths of a dollar, which are whole numbers at these
 * prices, so no rounding builds up. A count that is not a whole number, 0 or
 * more, throws: a figure that cannot be trusted is never a low one.
 */
function spendOf(rows) {
  let billionths = 0;
  const unknown = new Set();
  for (const row of rows) {
    const { known, rates } = priceOf(row.model);
    if (!known) unknown.add(String(row.model));
    for (const kind of KINDS) {
      const tokens = row[kind];
      if (!Number.isSafeInteger(tokens) || tokens < 0) throw new Error(`the ${kind} count for ${row.model} is not a whole number of tokens`);
      billionths += tokens * Math.round(rates[kind] * 1000);
    }
  }
  if (!Number.isSafeInteger(billionths)) throw new Error('the spend is too large to add up exactly');
  return { cents: Math.ceil(billionths / 1e7), unknownModels: [...unknown].sort() };
}

const ZONE = 'America/Denver';

/** Midnight, Mountain time, at the start of a date (a day past the month's end rolls over), in milliseconds. */
function mountainMidnight(year, month, day) {
  const utc = Date.UTC(year, month - 1, day);
  // Denver is 6 hours behind UTC in summer and 7 in winter; the one whose local hour is 0 is midnight.
  for (const hours of [6, 7]) {
    const t = utc + hours * 3600000;
    if (Number(new Date(t).toLocaleString('en-US', { timeZone: ZONE, hour: 'numeric', hourCycle: 'h23' })) === 0) return t;
  }
  return utc + 7 * 3600000;
}

/** Around the instant `at`: when its Mountain-time day and month began, and its next midnight, in milliseconds. */
function windowsAt(at) {
  const [year, month, day] = new Date(at).toLocaleDateString('en-CA', { timeZone: ZONE }).split('-').map(Number);
  return {
    dayStart: mountainMidnight(year, month, day),
    monthStart: mountainMidnight(year, month, 1),
    nextMidnight: mountainMidnight(year, month, day + 1),
  };
}

/**
 * The answer: `{ verdict, today, month, limit, secondsToMidnight,
 * unknownModels }`. `verdict` is `open` while today's spend is under the
 * limit and `closed` at or over it, so a limit of 0 is always closed. `today`
 * and `month` are dollars as text ("12.30"); `limit` is whole dollars.
 */
function spendVerdict({ todayRows, monthRows, limit, at }) {
  if (!Number.isInteger(limit) || limit < LIMIT_RANGE.min || limit > LIMIT_RANGE.max) throw new Error('the daily limit is not a whole number of dollars in range');
  const today = spendOf(todayRows);
  const month = spendOf(monthRows);
  return {
    verdict: today.cents < limit * 100 ? 'open' : 'closed',
    today: (today.cents / 100).toFixed(2),
    month: (month.cents / 100).toFixed(2),
    limit,
    secondsToMidnight: Math.max(1, Math.ceil((windowsAt(at).nextMidnight - at) / 1000)),
    unknownModels: month.unknownModels,
  };
}

const DOLLARS = /^[0-9]+\.[0-9]{2}$/;

/**
 * The door's one line from the tracker's answer, `open <today> <month>
 * <limit>` or `closed <seconds> <today> <month> <limit>`; null when the
 * answer is not one, or contradicts itself (open at or over the limit), and
 * then the door fails instead of printing it.
 */
function answerLine(answer) {
  const { verdict, today, month, limit, secondsToMidnight } = answer ?? {};
  if (typeof today !== 'string' || !DOLLARS.test(today) || typeof month !== 'string' || !DOLLARS.test(month) || !Number.isInteger(limit) || limit < 0) return null;
  if (verdict === 'open') return Number(today) < limit ? `open ${today} ${month} ${limit}` : null;
  if (verdict === 'closed' && Number.isInteger(secondsToMidnight) && secondsToMidnight > 0) return `closed ${secondsToMidnight} ${today} ${month} ${limit}`;
  return null;
}

module.exports = {
  PAID_API_ACCOUNT, LIMIT_KEY, DEFAULT_LIMIT, LIMIT_RANGE,
  PRICES, PRICES_READ_ON, PRICES_FROM, DEAREST,
  priceOf, spendOf, windowsAt, spendVerdict, answerLine,
};
