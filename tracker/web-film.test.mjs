// The Reporting page's video button (SP-878): what the button shows for each
// state, which kept film matches the filters showing, the player's markup,
// and that the page never redraws itself to follow a film's progress.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SRC = readFileSync(fileURLToPath(new URL('./web/page-reporting.mjs', import.meta.url)), 'utf8');
const between = (from, to) => SRC.slice(SRC.indexOf(from), SRC.indexOf(to));
const escapeHtml = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const code = `${between('/** The filters the page shows', 'let filmTimer').replace(/export /g, '')}return { filmFiltersOf, filmMatches, filmName, filmView, filmButtonHtml, filmPlayerHtml, filmPlayerBody };`;
const film = new Function('escapeHtml', 'when', code)(escapeHtml, (x) => `at ${x}`);

const names = new Map([['alpha', 'Alpha']]);
const types = [{ key: 'fix', label: 'Fix' }];
const name = (f) => film.filmName(f, names, types);
const week = { preset: 'week', from: '2026-12-01', to: '2026-12-07' };

test('the filters showing become the start call: project or all, type or any, dates, and All Time sent as All Time', () => {
  assert.deepEqual(film.filmFiltersOf({ project: 'alpha', type: 'fix', range: week }), { project: 'alpha', type: 'fix', all: false, from: '2026-12-01', to: '2026-12-07' });
  assert.deepEqual(film.filmFiltersOf({ project: '', type: '', range: week }), { project: null, type: null, all: false, from: '2026-12-01', to: '2026-12-07' });
  assert.deepEqual(film.filmFiltersOf({ project: null, type: 'none', range: { preset: 'all', from: '', to: '' } }), { project: null, type: 'none', all: true, from: null, to: null });
});

test('a kept film matches only the same project, type and dates', () => {
  const kept = { project: 'alpha', type: null, from: '2026-12-01', to: '2026-12-07', all: false };
  const now = { project: 'alpha', type: null, all: false, from: '2026-12-01', to: '2026-12-07' };
  assert.equal(film.filmMatches(kept, now), true);
  for (const change of [{ project: null }, { type: 'fix' }, { to: '2026-12-08' }, { from: '2026-11-30' }, { all: true, from: null, to: null }]) {
    assert.equal(film.filmMatches(kept, { ...now, ...change }), false, JSON.stringify(change));
  }
  assert.equal(film.filmMatches({ project: null, type: null, all: true, from: null, to: null }, { project: null, type: null, all: true, from: null, to: null }), true);
});

test('the button: Make, Making with the percent, Play, and disabled with the page\'s own reason; a film being made shows whatever the filters say', () => {
  const current = { project: 'alpha', type: null, all: false, from: '2026-12-01', to: '2026-12-07' };
  const view = (state, problem = null, cur = current) => film.filmView({ state, current: cur, problem, name });
  assert.equal(view(null).mode, 'checking');
  assert.equal(view({ making: null, failed: null, films: [] }).mode, 'make');
  assert.match(view({ making: null, failed: null, films: [] }).title, /^Make a Pipeline Video for Alpha, every type, 2026-12-01 to 2026-12-07$/);
  const making = view({ making: { percent: 41.6, filters: { project: 'beta', type: 'fix', all: true } }, failed: null, films: [] });
  assert.equal(making.mode, 'making');
  assert.equal(making.text, '42%');
  assert.match(making.title, /beta, Fix, All Time: 42% done/, 'the hover text names the film being made');
  assert.equal(view({ making: { percent: 3, filters: null }, failed: null, films: [] }, 'The start date is after the end date.').mode, 'making');
  const kept = { id: 'pipeline-one', project: 'alpha', type: null, from: '2026-12-01', to: '2026-12-07', all: false };
  const play = view({ making: null, failed: null, films: [kept] });
  assert.equal(play.mode, 'play');
  assert.equal(play.film.id, 'pipeline-one');
  const off = view({ making: null, failed: null, films: [] }, 'Pick a Start Date.');
  assert.equal(off.mode, 'disabled');
  assert.equal(off.title, 'Pick a Start Date.');
  // A failed film is never offered: only kept films are in the list, and a failure leaves the button on Make.
  assert.equal(view({ making: null, failed: { reason: 'It broke.' }, films: [] }).mode, 'make');
});

test('the player: the film from its own address, a caption, Download and Make Again, and the other films; every stored word is escaped', () => {
  const shown = { id: 'pipeline-one', caption: 'Alpha <b>x</b>', madeAt: '2026-12-29T10:00:00Z', closingCount: 4 };
  const other = { id: 'pipeline-two', project: '<i>', type: null, from: '2026-12-01', to: '2026-12-02', all: false, madeAt: '2026-12-28T10:00:00Z' };
  const html = film.filmPlayerBody(shown, [other], name);
  assert.match(html, /<video class="film-video" controls preload="metadata" src="\/films\/pipeline-one\/play">/);
  assert.match(html, /<a class="btn film-download" href="\/films\/pipeline-one\/download" download>Download<\/a>/);
  assert.match(html, /<button type="button" class="btn film-again">Make Again<\/button>/);
  assert.match(html, /data-film="pipeline-two"/);
  assert.doesNotMatch(html, /<b>x<\/b>|<i>/);
  assert.doesNotMatch(film.filmPlayerBody(shown, [], name), /Other Kept Films/);
  assert.match(film.filmPlayerHtml(), /<dialog class="kpi-details film-player"/);
  assert.match(film.filmButtonHtml(), /class="film-button"/);
});

test('the page follows a film without redrawing itself, stops when it is left, and closing the player stops the video', () => {
  const wire = between('function wireFilm(', 'function wireSectionInfo(');
  assert.match(wire, /unrecorded: true/, 'the check is not one of the reads that redraw the page');
  assert.doesNotMatch(wire, /drawReporting\(/, 'it never redraws the page');
  assert.match(wire, /if \(!isCurrent\(\)\) return;/, 'the checking stops when the page is left');
  assert.match(wire, /\(state === null \|\| state\.making\)\) filmTimer = setTimeout/, 'it checks again while a film is being made, and while the first answer has not come');
  assert.match(wire, /video\.pause\(\); video\.removeAttribute\('src'\); video\.load\(\);/);
  assert.match(SRC, /const canFilm = me\?\.kind === 'human' && canEditMembers === true;/, 'the button is drawn only for an admin');
});

test('each failure is shown once, however often the page loads, and a signed-out click shows the sign-in screen', () => {
  const wire = between('function wireFilm(', 'function wireSectionInfo(');
  assert.match(wire, /if \(!failureSeen\(next\.failed\)\) \{ markFailureSeen\(next\.failed\); note\(next\.failed\.reason\); \}/);
  assert.equal((wire.match(/err instanceof SignedOut\) \{ drawSignIn\(\); return; \}/g) || []).length, 2, 'the start and the check both show the sign-in screen');
  const seen = new Function('sessionStorage', `${between('const FILM_SEEN_KEY', 'let filmTimer') || ''}${SRC.slice(SRC.indexOf('const FILM_SEEN_KEY'), SRC.indexOf('/**\n * The video button and player.'))}return { failureSeen, markFailureSeen };`);
  const kept = new Map();
  const store = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) };
  const one = seen(store);
  const failure = { at: '2026-12-30T10:00:00Z', reason: 'No disk.' };
  assert.equal(one.failureSeen(failure), false);
  one.markFailureSeen(failure);
  assert.equal(one.failureSeen(failure), true);
  assert.equal(one.failureSeen({ at: '2026-12-30T11:00:00Z', reason: 'No disk.' }), false, 'a second failure is a new one');
  assert.equal(seen(store).failureSeen(failure), true, 'a reload of the page does not say it again');
});

test('the page-wide link handler leaves a link with a download attribute to the browser', () => {
  const app = readFileSync(fileURLToPath(new URL('./web/app.mjs', import.meta.url)), 'utf8');
  assert.match(app, /a\.target === '_blank' \|\| a\.hasAttribute\('download'\) \|\| a\.origin !== location\.origin/);
});

test('the video button stretches to the height of the filter bar, with icons and percent sized by the style sheet', () => {
  const css = readFileSync(fileURLToPath(new URL('./web/app.css', import.meta.url)), 'utf8');
  const phone = readFileSync(fileURLToPath(new URL('./web/phone.css', import.meta.url)), 'utf8');
  const page = readFileSync(fileURLToPath(new URL('./web/page-reporting.mjs', import.meta.url)), 'utf8');
  const rule = /\nbutton\.film-button \{([^}]*)\}/.exec(css)[1];
  assert.match(rule, /min-height: var\(--filter-bar-height\)/);
  assert.doesNotMatch(rule, /(^|[ ;])height:/, 'no height of its own: it would stop following the bar');
  assert.match(/\n\.report-bar \{([^}]*)\}/.exec(css)[1], /align-items: stretch/);
  assert.match(rule, /width: var\(--film-button-width\)/, 'the same size in every state');
  assert.match(rule, /font-size: var\(--text-xl\)/, 'the percent grows with the button');
  assert.match(css, /button\.film-button svg \{ width: auto; height: var\(--film-icon-size\); \}/);
  assert.doesNotMatch(page.slice(page.indexOf('const FILM_ICON'), page.indexOf('const PLAY_ICON') + 300), /width="18"/, 'the icon size is no longer typed into the markup');
  assert.match(page, /const FILM_ICON = '<svg viewBox="2 6 19 12"/, 'cropped to the camera, so it is as tall as the style sheet says');
  assert.match(page, /const PLAY_ICON = '<svg viewBox="7 4.5 13 15"/);
  assert.match(phone, /button\.film-button \{ width: var\(--film-button-width\); height: var\(--tap-target\); \}/);
  assert.match(phone, /main button\.film-button \{ font-size: var\(--text-xl\) !important;/, 'beats the sheet-wide 16px on phone buttons');
});

test('the video button is green with the camera, yellow with the percent and red with the play icon', () => {
  const css = readFileSync(fileURLToPath(new URL('./web/app.css', import.meta.url)), 'utf8');
  const background = (mode, state = '') => css.split('\n').find((l) => l.startsWith(`button.film-button[data-mode="${mode}"]${state} {`)) ?? '';
  assert.match(background('make'), /background: var\(--btn-green\)/);
  assert.match(background('make', ':is(:hover, :focus-visible)'), /background: var\(--btn-green-hover\)/);
  assert.match(background('disabled'), /background: var\(--btn-green-disabled\)/);
  assert.match(background('play'), /background: var\(--btn-danger-flat\)/);
  assert.match(background('play', ':is(:hover, :focus-visible)'), /background: var\(--btn-danger-flat-hover\)/);
  assert.match(background('making'), /background: var\(--film-making\); \}/, 'yellow, and the percent keeps its dark ink');
  assert.match(background('making', ':is(:hover, :focus-visible)'), /background: var\(--film-making-hover\)/);
});
