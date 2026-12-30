const test = require('node:test');
const assert = require('node:assert/strict');
const p = require('./paidApiSpend.js');

const row = (model, over = {}) => ({ model, input: 0, output: 0, cacheWrite: 0, cacheRead: 0, ...over });
const verdict = (todayRows, limit, over = {}) => p.spendVerdict({ todayRows, monthRows: todayRows, limit, at: Date.parse('2026-12-30T22:00:00Z'), ...over });
/** `cents` of spend, as Opus 5.6 output at $20 per million tokens. */
const cents = (n) => [row('claude-opus-5-6', { output: n * 500 })];

test('each kind of token is priced at its own list rate, cache writes at the one-hour one', () => {
  const million = { input: 1e6, output: 1e6, cacheWrite: 1e6, cacheRead: 1e6 };
  assert.deepEqual(p.spendOf([row('claude-opus-5-6', million)]), { cents: 3220, unknownModels: [] });
  assert.equal(p.spendOf([row('claude-sonnet-5-5', million)]).cents, 1610);
  assert.equal(p.spendOf([row('claude-opus-5-6', { cacheWrite: 1e6 })]).cents, 800, '2x input, not the 5-minute 1.25x');
});

test('every price keeps the one-hour cache write at twice the input, and is a whole number of billionths', () => {
  for (const [model, r] of Object.entries(p.PRICES)) {
    assert.equal(r.cacheWrite, r.input * 2, model);
    for (const v of Object.values(r)) assert.ok(v > 0 && Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-9, `${model}: ${v}`);
  }
  assert.match(p.PRICES_READ_ON, /^\d{4}-\d{2}-\d{2}$/);
});

test('a release date or a [1m] mark on the model id finds the same price', () => {
  for (const id of ['claude-haiku-4-5-20251001', 'claude-haiku-4-5[1m]', 'Claude-Haiku-4-5']) assert.equal(p.priceOf(id).rates, p.PRICES['claude-haiku-4-5'], id);
  assert.equal(p.priceOf('claude-opus-5').known, true);
});

test('an unknown model is priced at the dearest known rate and named', () => {
  assert.deepEqual(p.DEAREST, { input: 10, output: 50, cacheWrite: 20, cacheRead: 1 });
  assert.deepEqual(p.spendOf([row('claude-next-9', { output: 1e6 })]), { cents: 5000, unknownModels: ['claude-next-9'] });
  assert.equal(p.priceOf('constructor').known, false, 'only the table\'s own names');
});

test('a part of a cent counts as a whole one; a bad count throws', () => {
  assert.equal(p.spendOf([row('claude-opus-5-6', { output: 1 })]).cents, 1);
  assert.equal(p.spendOf([]).cents, 0);
  for (const bad of [-1, 1.5, null, '5', NaN]) assert.throws(() => p.spendOf([row('claude-opus-5-6', { output: bad })]), /not a whole number/);
});

test('spend equal to the limit is closed, one cent under is open, and a limit of 0 is always closed', () => {
  assert.deepEqual([verdict(cents(5000), 50).verdict, verdict(cents(5000), 50).today], ['closed', '50.00']);
  assert.deepEqual([verdict(cents(4999), 50).verdict, verdict(cents(4999), 50).today], ['open', '49.99']);
  assert.equal(verdict([], 0).verdict, 'closed');
  for (const bad of [NaN, -1, 1001, 49.5]) assert.throws(() => verdict([], bad), /daily limit/);
});

test('days and months begin at midnight Mountain time, in winter, in summer and on the days the clock changes', () => {
  const w = (iso) => Object.fromEntries(Object.entries(p.windowsAt(Date.parse(iso))).map(([k, v]) => [k, new Date(v).toISOString()]));
  assert.deepEqual(w('2026-12-31T06:59:59Z'), { dayStart: '2026-12-30T07:00:00.000Z', monthStart: '2026-12-01T07:00:00.000Z', nextMidnight: '2026-12-31T07:00:00.000Z' });
  assert.deepEqual(w('2027-01-01T06:59:59Z').monthStart, '2026-12-01T07:00:00.000Z', 'still December in Mountain time');
  assert.deepEqual(w('2027-01-01T07:00:00Z').monthStart, '2027-01-01T07:00:00.000Z');
  assert.equal(w('2026-12-31T20:00:00Z').nextMidnight, '2027-01-01T07:00:00.000Z', 'the year rolls over');
  assert.deepEqual(w('2026-07-04T18:00:00Z'), { dayStart: '2026-07-04T06:00:00.000Z', monthStart: '2026-07-01T06:00:00.000Z', nextMidnight: '2026-07-05T06:00:00.000Z' });
  assert.deepEqual(w('2026-11-01T18:00:00Z'), { dayStart: '2026-11-01T06:00:00.000Z', monthStart: '2026-11-01T06:00:00.000Z', nextMidnight: '2026-11-02T07:00:00.000Z' });
  assert.deepEqual(w('2027-03-14T18:00:00Z'), { dayStart: '2027-03-14T07:00:00.000Z', monthStart: '2027-03-01T07:00:00.000Z', nextMidnight: '2027-03-15T06:00:00.000Z' });
});

test('the line is the verdict first, and anything that is not a whole answer is none', () => {
  const open = { verdict: 'open', today: '1.20', month: '30.00', limit: 50, secondsToMidnight: 60 };
  assert.equal(p.answerLine(open), 'open 1.20 30.00 50');
  assert.equal(p.answerLine({ ...open, verdict: 'closed', today: '50.00' }), 'closed 60 50.00 30.00 50');
  for (const bad of [null, undefined, {}, { ...open, verdict: 'yes' }, { ...open, today: 1.2 }, { ...open, month: 'x' }, { ...open, limit: null }, { ...open, today: '50.00' }, { ...open, limit: 0 }, { ...open, verdict: 'closed', secondsToMidnight: 0 }]) {
    assert.equal(p.answerLine(bad), null, JSON.stringify(bad));
  }
});
