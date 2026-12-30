'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const C = require('./auditCards.js');

// Mountain time in winter is UTC-7, in summer UTC-6.
const at = (iso) => new Date(iso);
const LINK = 'http://mac-mini.local:4180/t/SP-900';

test('dueDay: places 1, 2, 3 land on days 1, 3, 5, two apart, wrapping round after day 28', () => {
  assert.deepEqual([1, 2, 3, 4, 10].map(C.dueDay), [1, 3, 5, 7, 19]);
  assert.equal(C.dueDay(14), 27);
  assert.equal(C.dueDay(15), 1);
  assert.throws(() => C.dueDay(0));
  assert.throws(() => C.dueDay('x'));
});

test('with ten projects no two share a day', () => {
  const days = Array.from({ length: 10 }, (_, i) => C.dueDay(i + 1));
  assert.equal(new Set(days).size, 10);
});

test('dueNow: one card on the project\'s day, after noon Mountain time, never before', () => {
  // place 2 -> day 3. 2027-02-03 12:00 MST = 19:00Z.
  assert.equal(C.dueNow({ now: at('2027-02-03T18:59:00Z'), place: 2 }).due, false);
  const yes = C.dueNow({ now: at('2027-02-03T19:00:00Z'), place: 2 });
  assert.equal(yes.due, true);
  assert.equal(yes.day, 3);
});

test('dueNow: none twice in a month, and none while an earlier card is open', () => {
  const filed = [{ id: 'SP-1', status: 'Live', created: '2027-02-03T19:05:00Z' }];
  assert.match(C.dueNow({ now: at('2027-02-10T20:00:00Z'), place: 2, cards: filed }).why, /already filed/);
  const open = [{ id: 'SP-1', status: 'Needs your input', created: '2027-01-03T19:05:00Z' }];
  assert.match(C.dueNow({ now: at('2027-02-10T20:00:00Z'), place: 2, cards: open }).why, /SP-1.*still open/);
  const queued = [{ id: 'SP-1', status: 'Queued', created: '2026-12-01T19:05:00Z' }];
  assert.equal(C.dueNow({ now: at('2027-02-10T20:00:00Z'), place: 2, cards: queued }).due, false);
});

test('dueNow: one catch-up card after missed days, none made up for whole missed months', () => {
  // The Mini was off on Feb 3: the pass on Feb 9 files it once.
  const prior = [{ id: 'SP-0', status: 'Live', created: '2027-01-03T19:05:00Z' }];
  const a = C.dueNow({ now: at('2027-02-09T20:00:00Z'), place: 2, cards: prior });
  assert.equal(a.due, true);
  // Several months missed: one card still, not one per month.
  const old = [{ id: 'SP-1', status: 'Live', created: '2026-09-03T19:05:00Z' }];
  assert.equal(C.dueNow({ now: at('2027-02-09T20:00:00Z'), place: 2, cards: old }).due, true);
  // And after that one is filed, no more that cycle.
  const now = [...old, { id: 'SP-2', status: 'Live', created: '2027-02-09T20:01:00Z' }];
  assert.equal(C.dueNow({ now: at('2027-02-09T21:00:00Z'), place: 2, cards: now }).due, false);
});

test('dueNow: none inside 28 days of the last finished audit, or 21 of the last card', () => {
  // PressPlay: audited 2026-12-28; its first card is on 2027-01-25 at the earliest.
  const lastAudit = { date: '2026-12-28', level: 'standard' };
  const early = C.dueNow({ now: at('2027-01-20T20:00:00Z'), place: 2, lastAudit });
  assert.equal(early.due, false);
  assert.match(early.why, /January 25, 2027/);
  assert.equal(C.dueNow({ now: at('2027-01-25T18:00:00Z'), place: 2, lastAudit }).due, false); // before noon
  assert.equal(C.dueNow({ now: at('2027-01-25T19:30:00Z'), place: 2, lastAudit }).due, true);
  // The card gap: last card Jan 25, so the February card waits until Feb 15.
  const cards = [{ id: 'SP-1', status: 'Live', created: '2027-01-25T19:30:00Z' }];
  const wait = C.dueNow({ now: at('2027-02-10T20:00:00Z'), place: 2, lastAudit, cards });
  assert.equal(wait.due, false);
  assert.match(wait.why, /February 15, 2027/);
  assert.equal(C.dueNow({ now: at('2027-02-15T20:00:00Z'), place: 2, lastAudit, cards }).due, true);
});

test('dueNow: a paused project gets no card, and is asked at the next pass once the pause ends', () => {
  const when = at('2027-02-09T20:00:00Z');
  const prior = [{ id: 'SP-0', status: 'Live', created: '2027-01-03T19:05:00Z' }];
  assert.equal(C.dueNow({ now: when, place: 2, cards: prior, paused: 'the pipeline is paused' }).due, false);
  assert.equal(C.dueNow({ now: when, place: 2, cards: prior, paused: null }).due, true);
});

test('dueNow: a project with no earlier card waits for its own day, so first cards are spread out', () => {
  // Day 3; it is the evening of Feb 9 and the project has never had a card: not now, on Feb 3 of the next month.
  const first = C.dueNow({ now: at('2027-02-09T20:00:00Z'), place: 2 });
  assert.equal(first.due, false);
  assert.match(first.why, /its own day/);
  assert.match(first.why, /March 3, 2027/);
  // On its own day, any time after noon, it is asked.
  assert.equal(C.dueNow({ now: at('2027-02-03T22:00:00Z'), place: 2 }).due, true);
  assert.equal(C.dueNow({ now: at('2027-02-04T18:59:00Z'), place: 2 }).due, true);
  assert.equal(C.dueNow({ now: at('2027-02-04T19:00:00Z'), place: 2 }).due, false);
});

test('readCardOptions reads a card as `ask` stores it, bold-wrapped, at every recommendation', () => {
  const stored = '**NEEDED FROM DANE: A) **Run a standard audit.** What changed. (Recommended) ④**\n**B) **Run a deep audit.** All.**\n**C) **Skip this month.** None.**';
  assert.deepEqual(C.readCardOptions(stored), { aLevel: 'standard', recommended: 'A' });
  assert.deepEqual(C.readCardOptions(stored.replace(' (Recommended) ④', '').replace('All.**', 'All. (Recommended) ③**')), { aLevel: 'standard', recommended: 'B' });
  assert.deepEqual(C.readCardOptions('**NEEDED FROM DANE: A) **Run a light audit.** Q.**\n**C) **Skip.** (Recommended) ③**'), { aLevel: 'light', recommended: 'C' });
  assert.equal(C.readCardOptions('nothing like a card'), null);
});

test('due times follow daylight saving: noon is noon on the Mountain clock all year', () => {
  // place 1 -> day 1. 2027-07-01 12:00 MDT = 18:00Z.
  assert.equal(C.dueNow({ now: at('2027-07-01T17:59:00Z'), place: 1 }).due, false);
  assert.equal(C.dueNow({ now: at('2027-07-01T18:00:00Z'), place: 1 }).due, true);
});

test('recommend follows the figures: 100 deep, 15 standard, 1 light, none skip; never audited is standard', () => {
  assert.equal(C.recommend({ merged: 100 }).level, 'deep');
  assert.equal(C.recommend({ merged: 99 }).level, 'standard');
  assert.equal(C.recommend({ merged: 15 }).level, 'standard');
  assert.equal(C.recommend({ merged: 14 }).level, 'light');
  assert.equal(C.recommend({ merged: 1 }).level, 'light');
  assert.equal(C.recommend({ merged: 0 }).level, 'skip');
  assert.equal(C.recommend({ merged: 0, never: true }).level, 'standard');
  assert.equal(C.recommend({ merged: 400, never: true }).level, 'standard');
  assert.match(C.recommend({ merged: 3, never: true }).why, /whole project/);
});

test('with changesOnly on, deep is never recommended', () => {
  for (const merged of [0, 1, 14, 15, 99, 100, 500]) {
    assert.notEqual(C.recommend({ merged, changesOnly: true }).level, 'deep', `${merged}`);
  }
  assert.equal(C.recommend({ merged: 150, changesOnly: true }).level, 'standard');
  assert.equal(C.recommend({ merged: 150 }).level, 'deep');
});

test('the figures live in one place: the audit command quotes them', () => {
  const skill = readFileSync(require('node:path').join(__dirname, '..', 'commands', 'audit', 'SKILL.md'), 'utf8');
  assert.match(skill, new RegExp(`about ${C.LEVEL_FIGURES.standard} or more pull\\s+requests`));
  assert.match(skill, new RegExp(`after about ${C.LEVEL_FIGURES.deep} merged pull\\s+requests`));
  assert.match(skill, /lib\/auditCards\.js/);
});

test('parseScope reads the level and date of a finished report, and nothing else', () => {
  assert.deepEqual(C.parseScope('Scope: level standard; project PressPlay; read abc1234..def5678; 2026-12-28; took 3 hours.'), { level: 'standard', date: '2026-12-28' });
  assert.deepEqual(C.parseScope('Scope: level deep; project X; read whole project up to abc1234; 2026-12-28; took 1 hour 5 minutes.'), { level: 'deep', date: '2026-12-28' });
  assert.equal(C.parseScope('AUDIT RUNNING: a standard audit started 2026-12-28 at 1:00 PM MST.'), null);
  assert.equal(C.parseScope('AUDIT FAILED: the standard audit did not finish: x. It ran for 3 hours.'), null);
});

test('parseAnswer: each letter and word, in any case', () => {
  const o = { aLevel: 'standard', recommended: 'A' };
  assert.deepEqual(C.parseAnswer('A', o), { ok: true, action: 'run', level: 'standard' });
  assert.deepEqual(C.parseAnswer(' a. ', o), { ok: true, action: 'run', level: 'standard' });
  assert.deepEqual(C.parseAnswer('Reply B', o), { ok: true, action: 'run', level: 'deep' });
  assert.deepEqual(C.parseAnswer('c', o), { ok: true, action: 'skip' });
  assert.deepEqual(C.parseAnswer('GO', o), { ok: true, action: 'run', level: 'standard' });
  assert.deepEqual(C.parseAnswer('go', { aLevel: 'light', recommended: 'B' }), { ok: true, action: 'run', level: 'deep' });
  assert.deepEqual(C.parseAnswer('go', { aLevel: 'light', recommended: 'C' }), { ok: true, action: 'skip' });
  assert.deepEqual(C.parseAnswer('Light', o), { ok: true, action: 'run', level: 'light' });
  assert.deepEqual(C.parseAnswer('STANDARD', o), { ok: true, action: 'run', level: 'standard' });
  assert.deepEqual(C.parseAnswer('deep', o), { ok: true, action: 'run', level: 'deep' });
  assert.deepEqual(C.parseAnswer('Skip', o), { ok: true, action: 'skip' });
  assert.deepEqual(C.parseAnswer('close', o), { ok: true, action: 'skip' });
});

test('parseAnswer: what it cannot read starts nothing and says what it could not read', () => {
  const o = { aLevel: 'standard', recommended: 'A' };
  for (const bad of ['', 'maybe later?', 'do the deep one but only security', 'D']) {
    const r = C.parseAnswer(bad, o);
    assert.equal(r.ok, false, bad);
    assert.ok(r.why.length > 5);
  }
  assert.match(C.parseAnswer('maybe later?', o).why, /maybe later\?/);
});

test('the card and the ask-again card pass the card check at every recommendation, the first audit included', async () => {
  const { parseCard, validateCard } = await import('../scripts/lib/operatorCard.mjs');
  const lastAudit = { date: '2026-12-28', level: 'standard' };
  const cases = [
    { merged: 0, lastAudit }, { merged: 1, lastAudit }, { merged: 7, lastAudit }, { merged: 15, lastAudit }, { merged: 60, lastAudit },
    { merged: 100, lastAudit }, { merged: 300, lastAudit }, { merged: 0, lastAudit: null }, { merged: 80, lastAudit: null },
    { merged: 300, lastAudit, changesOnly: true },
  ];
  for (const project of ['PressPlay', 'Alphire Spirality', 'The Very Long Named Project Of Many Words Indeed']) {
    for (const c of cases) {
      const rec = C.recommend({ merged: c.merged, never: !c.lastAudit, changesOnly: c.changesOnly });
      const text = C.card({ project, lastAudit: c.lastAudit, merged: c.merged, rec, changesOnly: c.changesOnly, link: LINK });
      const problems = validateCard(parseCard(text));
      assert.deepEqual(problems, [], `${project} ${JSON.stringify(c)}: ${problems.join(' | ')}`);
      assert.equal((text.match(/\(Recommended\)/g) || []).length, 1);
      const { recommended } = C.optionsFor(rec);
      assert.match(text, new RegExp(`^${recommended}\\) .*\\(Recommended\\)`, 'm'));
      const again = C.rereadCard({ project, why: 'it is not a letter', link: LINK, recommendedLetter: recommended });
      assert.deepEqual(validateCard(parseCard(again)), [], `${project} ask again`);
    }
  }
});

test('the card says the last audit\'s date and level and the merged count; a first audit says it reads the whole project', () => {
  const rec = C.recommend({ merged: 22 });
  const t = C.card({ project: 'PressPlay', lastAudit: { date: '2026-12-28', level: 'standard' }, merged: 22, rec, link: LINK });
  assert.match(t, /2026-12-28 at standard level; 22 pull requests have merged/);
  const first = C.card({ project: 'PressPlay', lastAudit: null, merged: 22, rec: C.recommend({ merged: 22, never: true }), link: LINK });
  assert.match(first, /never been audited/);
  assert.match(first, /whole project/);
});

test('nextCardAfter: the project\'s day in the month after the answer, never sooner than 21 days after the card', () => {
  const next = C.nextCardAfter({ answeredAt: at('2027-02-05T20:00:00Z'), cardCreated: '2027-02-03T19:05:00Z', place: 2 }); // day 3 of March
  assert.equal(C.isoDate(next), '2027-03-03');
  const late = C.nextCardAfter({ answeredAt: at('2027-01-28T20:00:00Z'), cardCreated: '2027-01-20T19:05:00Z', place: 2 }); // Feb 3 is 14 days on; Jan 20 + 21 = Feb 10 wins
  assert.equal(C.isoDate(late), '2027-02-10');
});

test('parseScope reads the older wording; the changes-only prompt keeps the scope line fixed; the card follows changesOnly', () => {
  assert.deepEqual(C.parseScope('Scope: standard audit of PressPlay, whole project (its first audit), read up to commit b4013876abc, 28 December 2026.'), { level: 'standard', date: '2026-12-28' });
  assert.equal(C.parseScope('Scope: unreadable'), null);
  const text = C.card({ project: 'Demo', lastAudit: null, merged: 3, rec: C.recommend({ merged: 3, never: true, changesOnly: true }), changesOnly: true, link: 'http://t.test/t/DM-9' });
  assert.doesNotMatch(text, /reads the whole project|and the risky parts/);
  assert.match(text, /last 30 days of changes/);
});

test('a card that hit the 500 cap says "or more"; a card held by the 28-day gap past its day is due when the gap ends', () => {
  const rec = C.recommend({ merged: 500 });
  assert.match(C.card({ project: 'Demo', lastAudit: { date: '2026-12-01', level: 'standard' }, merged: 500, capped: true, rec, link: 'http://t.test/t/DM-9' }), /500 or more pull requests have merged/);
  // Day 27 (place 14). Audit finished Feb 1 holds February's card to March 1; it is due March 1, not March 27.
  const cards = [{ id: 'DM-3', status: 'live', created: '2027-01-27T19:05:00Z', closed: '2027-01-28T19:05:00Z' }];
  const r = C.dueNow({ now: new Date('2027-03-01T20:00:00Z'), place: 14, cards, lastAudit: { date: '2027-02-01', level: 'standard' } });
  assert.equal(r.due, true, r.why);
});

test('an answer given late on the last day of a month counts for that month, though the card closed after midnight (SP-851)', () => {
  // Card Jan 25 (day 25, place 13); answered Jan 31 11:58 PM Mountain; closed Feb 1 12:05 AM. Feb 25 is due.
  const card = { id: 'DM-3', status: 'live', created: '2027-01-25T19:05:00Z', closed: '2027-02-01T07:05:00Z', answered: '2027-02-01T06:58:00Z' };
  const r = C.dueNow({ now: new Date('2027-02-25T20:00:00Z'), place: 13, cards: [card], lastAudit: null });
  assert.equal(r.due, true, r.why);
  // Without the answer's date the close time would count for February and swallow the card.
  const wrong = C.dueNow({ now: new Date('2027-02-25T20:00:00Z'), place: 13, cards: [{ ...card, answered: undefined }], lastAudit: null });
  assert.equal(wrong.due, false);
  assert.equal(C.isoDate(C.nextCardAfter({ answeredAt: new Date('2027-02-01T06:58:00Z'), cardCreated: card.created, place: 13 })), '2027-02-25');
});
