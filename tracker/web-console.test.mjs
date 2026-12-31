/**
 * Tests for the Console. One file per page (SP-352),
 * so two tickets changing two pages no longer edit one test file; what they
 * share is tracker/webTestKit.mjs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { areaGrid, contrast, escapeHtml, placePopup, renderConsole, renderDetours, detourPathData, MAP_DETOURS, DETOURS_KEY, routeName, routeHelpHtml, STAGE_HELP, helpOf, LOOP_QUEUE_STAGES, renderConsoleTile, renderTilePopup, renderHangupDot, HAND_RUN_MOVE, HAND_RUN_FREE_RULE, handRunPrompt, hangupsHidden, renderHangupStale, setLanesCheck, syncHangupStale, renderLaneTile, HANGUP_STALE_MS, consoleHeld, MAP_AREAS, MAP_UNITS, placeArea, driftOf, liveFade, slotShare, moreOpens, moreFeatures, tileSizeClass, TILE_MAX, TILE_MIN, TILE_COMPACT, TILE_TINY, LIVE_FADE_FLOOR, consoleNextChange, consoleAge, consoleWaiting, CONSOLE_UNKNOWN, consoleFeature, featureColourIndex, renderFeatureKey, consoleForProject, renderProjectPicker, FEATURE_PALETTE, SENT_BACK_SHADES, consoleSentBack, consoleRound, sentBackText, capInFlightText, glidesOf, buildRunning, laneRunning, runningAreas, GLIDE_AREA, GLIDE_AREAS, DRIFT_FULL_MS, tileMoves, MOVE_MIN, ribbonFill, RIBBON_FILL_PER_MINUTE, RIBBON_FILL_CEILING, linkIconsOf, renderLinkIcon, linkWhyHtml, linkIconLabel, linkIconSize, placeLinkIcon, LINK_ICON_MIN, LINK_NO_REASON } from './web/render.mjs';
import { pageScript, renderScript } from './pageScripts.mjs';
import { WEB, drawnCss, tasksHeaderSource } from './webTestKit.mjs';
import hangupRules from '../lib/hangup.js';

// ── The Console view (SP-233) ────────────────────────────────────────────────

const CONSOLE_NOW = Date.parse('2026-11-12T18:00:00.000Z');
const consoleTicket = (over = {}) => ({
  id: 'AL-7', project: 'alpha', name: 'Fix the thing', status: 'Queued', tags: [], priority: null, assignee: null,
  updatedAt: '2026-11-12T15:00:00.000Z', stageSince: '2026-11-12T15:00:00.000Z',
  waitingOnOperator: false, answerIn: false, pullRequest: null, hold: null,
  nextChange: { kind: 'lane', lane: 'Build', job: 'loop-build', running: false, due: '2026-11-12T18:12:00.000Z' },
  ...over,
});
const ALPHA = { slug: 'alpha', name: 'Alpha', prefix: 'AL', logo: 'https://alpha.example/logo.png' };
const BETA = { slug: 'beta', name: 'Beta', prefix: 'BE', logo: null };

test('a Console tile for a project with a logo: the logo, the number over it, stage, next change and time in stage, a link to the ticket', () => {
  const html = renderConsoleTile(consoleTicket(), ALPHA, CONSOLE_NOW);
  assert.match(html, /^<a class="tile" href="\/t\/AL-7" aria-label=/);
  assert.match(html, /<img class="tile-logo" src="https:\/\/alpha\.example\/logo\.png" alt="" referrerpolicy="no-referrer">/);
  assert.doesNotMatch(html, /tile-prefix/);
  assert.match(html, /<span class="tile-number">AL-7<\/span>/);
  assert.match(html, /<span class="fact stage" data-stage="Queued" title="Queued, round 1">Round 1<\/span>/);
  assert.match(html, /<span class="fact next">in 12 min<\/span>/);
  assert.match(html, /<span class="fact age">3h<\/span>/);
});

test('a Console tile for a project with no logo shows its ticket prefix in large letters; a logo that is not a web address is not drawn', () => {
  const html = renderConsoleTile(consoleTicket({ id: 'BE-2', project: 'beta' }), BETA, CONSOLE_NOW);
  assert.match(html, /<span class="tile-prefix" aria-hidden="true">BE<\/span>/);
  assert.doesNotMatch(html, /<img/);
  const odd = renderConsoleTile(consoleTicket(), { ...ALPHA, logo: 'javascript:alert(1)' }, CONSOLE_NOW);
  assert.doesNotMatch(odd, /<img|javascript:/);
  assert.match(odd, /<span class="tile-prefix" aria-hidden="true">AL<\/span>/);
  // No project in the answer: the prefix is read off the ticket number.
  assert.match(renderConsoleTile(consoleTicket({ id: 'ZZ-1' }), null, CONSOLE_NOW), /<span class="tile-prefix" aria-hidden="true">ZZ<\/span>/);
});

test('a Console tile waiting on the operator is ringed, and its next change is "You"', () => {
  const his = renderConsoleTile(consoleTicket({ status: 'Needs your input', waitingOnOperator: true, nextChange: { kind: 'operator' } }), ALPHA, CONSOLE_NOW);
  assert.match(his, /^<a class="tile waiting"/);
  assert.match(his, /<span class="fact next">You<\/span>/);
  assert.match(his, /waiting on you\.">/);
  // Only the loop's verdict rings a tile (SP-414): his answer being in, or his status alone, is the relay's move.
  assert.equal(consoleWaiting(consoleTicket({ status: 'Needs your input', answerIn: true })), false, 'an answer of his that is in');
  assert.equal(consoleWaiting(consoleTicket({ status: 'Ready to launch', nextChange: { kind: 'operator' } })), false, 'one of his statuses, with no verdict');
  assert.equal(consoleWaiting(consoleTicket({ status: 'Ready to launch', waitingOnOperator: true })), true, 'the verdict says it waits on him');
  const relay = renderConsoleTile(consoleTicket({ status: 'Needs your input', answerIn: true, nextChange: { kind: 'lane', lane: 'Relay', job: 'relay', running: false, due: '2026-11-12T18:03:00.000Z' } }), ALPHA, CONSOLE_NOW);
  assert.match(relay, /^<a class="tile" /);
  assert.match(relay, />in 3 min<\/span>/);
  assert.doesNotMatch(relay, />You<|waiting on you/);
  assert.equal(consoleWaiting(consoleTicket()), false);
  assert.match(renderConsoleTile(consoleTicket(), ALPHA, CONSOLE_NOW), /^<a class="tile" /);
});

test('a Console tile the build loop will not claim yet carries a "Waiting" mark titled with why; one next to build carries none, and a tile waiting on you keeps its ring (SP-377)', () => {
  const reasons = ['waits on al-3 (still open)', 'its Waits on: line names "x", which is not a ticket id or link'];
  const held = renderConsoleTile(consoleTicket({ hold: { reasons } }), ALPHA, CONSOLE_NOW);
  assert.match(held, /^<a class="tile held" /);
  assert.match(held, /<span class="tile-held">Waiting<\/span>/);
  assert.match(held, /aria-label="[^"]*; held: waits on al-3 \(still open\); [^"]*\.">/);
  assert.doesNotMatch(held, /class="tile[^"]*\bwaiting\b/, 'held is not "waiting on you"');
  const next = renderConsoleTile(consoleTicket(), ALPHA, CONSOLE_NOW);
  assert.doesNotMatch(next, /tile-held|held/);
  assert.equal(consoleHeld(consoleTicket()), '');
  assert.equal(consoleHeld(consoleTicket({ hold: { reasons: [] } })), '');
  const his = renderConsoleTile(consoleTicket({ status: 'Needs your input', waitingOnOperator: true, nextChange: { kind: 'operator' } }), ALPHA, CONSOLE_NOW);
  assert.match(his, /^<a class="tile waiting"/);
  assert.doesNotMatch(his, /tile-held/);
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /\.tile\.waiting \{ box-shadow: 0 0 0 3px var\(--status-warn\); \}/, 'the ring on a tile waiting on you is unchanged');
  assert.match(css, /\.tile-held \{[^}]*position: absolute;/);
  assert.match(css, /\.tile-tiny \.tile-held \{ display: none; \}/);
});

test('a Console tile whose next change is unknown shows a dash; Building and a running lane show "Now"', () => {
  for (const nextChange of [null, undefined, { kind: 'lane', due: null }, { kind: 'lane', due: 'not a time' }, { kind: 'odd' }]) {
    assert.deepEqual(consoleNextChange(nextChange, CONSOLE_NOW), { text: CONSOLE_UNKNOWN, title: 'When the next pass picks it up is not known' });
  }
  assert.match(renderConsoleTile(consoleTicket({ nextChange: null }), ALPHA, CONSOLE_NOW), /<span class="fact next">—<\/span>/);
  assert.equal(consoleNextChange({ kind: 'running', lane: 'Build', job: 'loop-build' }, CONSOLE_NOW).text, 'Now');
  assert.equal(consoleNextChange({ kind: 'lane', lane: 'Review', running: true, due: null }, CONSOLE_NOW).text, 'Now');
  assert.equal(consoleNextChange({ kind: 'lane', lane: 'Review', running: false, due: '2026-11-12T17:59:00.000Z' }, CONSOLE_NOW).text, 'Now', 'a pass already due');
  assert.equal(consoleNextChange({ kind: 'lane', lane: 'Review', running: false, due: '2026-11-12T20:10:00.000Z' }, CONSOLE_NOW).text, 'in 2 h');
});

test('a Console next change counts whole hours down the way it counts minutes, never rounding up', () => {
  const at = (minutes) => consoleNextChange({ kind: 'lane', lane: 'Review', running: false, due: new Date(CONSOLE_NOW + minutes * 60_000).toISOString() }, CONSOLE_NOW).text;
  assert.equal(at(59), 'in 59 min');
  assert.equal(at(60), 'in 1 h');
  assert.equal(at(89), 'in 1 h', 'not "in 1 h" at 89 and "in 2 h" at 90');
  assert.equal(at(90), 'in 1 h');
  assert.equal(at(119), 'in 1 h');
  assert.equal(at(120), 'in 2 h');
});

test('time in stage reads short: minutes, hours under two days, then days; an unreadable time is a dash', () => {
  assert.equal(consoleAge('2026-11-12T17:59:30.000Z', CONSOLE_NOW), '0m');
  assert.equal(consoleAge('2026-11-12T17:15:00.000Z', CONSOLE_NOW), '45m');
  assert.equal(consoleAge('2026-11-11T18:00:00.000Z', CONSOLE_NOW), '24h');
  assert.equal(consoleAge('2026-11-09T18:00:00.000Z', CONSOLE_NOW), '3d');
  assert.equal(consoleAge(null, CONSOLE_NOW), CONSOLE_UNKNOWN);
});

test('a Console tile escapes every piece of ticket and project text', () => {
  const html = renderConsoleTile(consoleTicket({ id: 'AL-<b>', name: '<script>alert(1)</script> "x"', status: '<i>Queued</i>' }), { ...ALPHA, prefix: '<u>', logo: 'https://a.example/x.png?"><script>' }, CONSOLE_NOW);
  assert.doesNotMatch(html, /<script>|<b>|<i>|<u>|"><script/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &quot;x&quot;/);
  assert.match(html, /href="\/t\/AL-%3Cb%3E"/);
});

test('the Console map: an area per stage in the loop\'s order, each with its name, count and place; no ticket dropped, an unknown status listed under the map (SP-333)', () => {
  const answer = {
    projects: [ALPHA, BETA],
    tickets: [
      consoleTicket({ id: 'AL-1', status: 'Queued' }),
      consoleTicket({ id: 'BE-1', project: 'beta', status: 'Needs your input', waitingOnOperator: true, nextChange: { kind: 'operator' } }),
      consoleTicket({ id: 'AL-2', status: 'Odd' }),
    ],
  };
  const html = renderConsole(answer, CONSOLE_NOW);
  const order = [...html.matchAll(/<section class="map-area" data-stage="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ['Requested', 'Needs your input', 'Queued', 'Building', 'In review', 'Rework', 'Ready to launch', 'Live']);
  assert.ok(!order.includes('Go'), '"Go" is the operator\'s answer, not a stage');
  assert.match(html, /<div class="console"><p class="map-detours-key quiet">[^<]+<\/p><div class="console-map" role="group" aria-label="The loop">/);
  assert.match(html, /data-area="Requested" data-x="0" data-y="0" data-w="0\.2" data-h="0\.8"><h2><button type="button" class="stage-name" aria-haspopup="dialog">Requested<\/button><span class="count quiet">0<\/span><\/h2><div class="tiles"><\/div>/);
  const area = (s) => html.slice(html.indexOf(`<section class="map-area" data-stage="${s}"`), html.indexOf('</section>', html.indexOf(`<section class="map-area" data-stage="${s}"`)));
  assert.match(area('Queued'), /<a class="tile" data-x="[\d.]+" data-y="[\d.]+" data-size="[\d.]+" href="\/t\/AL-1"/);
  assert.match(area('Needs your input'), /<a class="tile waiting" data-x=[^>]*href="\/t\/BE-1"/);
  assert.match(html, /<section class="console-other"><h2>Other Statuses<\/h2><div class="tiles"><a class="tile" href="\/t\/AL-2"/);
  assert.doesNotMatch(html, /style="/, 'places are data, never a style attribute');
  assert.match(renderConsole(null, CONSOLE_NOW), /^<div class="console"><p class="map-detours-key quiet">[^<]+<\/p><div class="console-map"[^>]*>(<section class="map-area"[\s\S]*?<\/section>){8}<svg class="map-detours"[\s\S]*?<\/svg><\/div><\/div>$/);
});

test('the Console map\'s areas tile the map with no overlap, in the layout the operator drew (SP-333, SP-374)', () => {
  const inside = (a) => a.x >= 0 && a.y >= 0 && a.x + a.w <= MAP_UNITS.width && a.y + a.h <= MAP_UNITS.height;
  const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  assert.ok(MAP_AREAS.every(inside));
  for (const a of MAP_AREAS) for (const b of MAP_AREAS) if (a !== b) assert.ok(!overlap(a, b), `${a.status} overlaps ${b.status}`);
  assert.equal(MAP_AREAS.reduce((n, a) => n + a.w * a.h, 0), MAP_UNITS.width * MAP_UNITS.height, 'every part of the map belongs to a stage');
  const at = Object.fromEntries(MAP_AREAS.map((a) => [a.status, a]));
  // SP-374, the operator's picture: Requested tall on the left, spanning both rows.
  assert.deepEqual([at.Requested.x, at.Requested.y], [0, 0]);
  assert.equal(at.Requested.h, at.Queued.h + at['Needs your input'].h);
  // The top row, left to right: Queued, Building, In review, meeting edge to edge.
  const top = ['Queued', 'Building', 'In review'];
  const bottom = ['Needs your input', 'Rework', 'Ready to launch'];
  assert.equal(at.Queued.x, at.Requested.x + at.Requested.w);
  for (const s of top) assert.equal(at[s].y, 0, `${s} is on the top row`);
  for (let i = 1; i < top.length; i++) assert.equal(at[top[i]].x, at[top[i - 1]].x + at[top[i - 1]].w, `${top[i]} right of ${top[i - 1]}`);
  // Each stop off the path under the stage above it, the same width.
  bottom.forEach((s, i) => {
    assert.equal(at[s].x, at[top[i]].x, `${s} under ${top[i]}`);
    assert.equal(at[s].w, at[top[i]].w);
    assert.equal(at[s].y, at[top[i]].y + at[top[i]].h);
  });
  // Live: one strip across the whole width, under both rows, about a third the height of a row.
  assert.deepEqual([at.Live.x, at.Live.w, at.Live.y], [0, MAP_UNITS.width, at.Requested.h]);
  assert.ok(at.Live.h <= at.Queued.h / 2, 'Live is a short strip');
  // Exits follow the layout.
  assert.deepEqual(Object.fromEntries(MAP_AREAS.map((a) => [a.status, a.exit])), {
    Requested: 'right', 'Needs your input': 'up', Queued: 'right', Building: 'right', 'In review': 'down', Rework: 'up', 'Ready to launch': 'down', Live: 'right',
  });
  // The shares the page draws by meet exactly too: rounding must not push one area onto its neighbour.
  const drawn = [...renderConsole(null, CONSOLE_NOW).matchAll(/data-area="([^"]+)" data-x="([\d.]+)" data-y="([\d.]+)" data-w="([\d.]+)" data-h="([\d.]+)"/g)]
    .map(([, status, x, y, w, h]) => ({ status, x: +x, y: +y, w: +w, h: +h }));
  assert.equal(drawn.length, MAP_AREAS.length);
  const eps = 1e-9;
  for (const a of drawn) for (const b of drawn) if (a !== b) assert.ok(!(a.x + eps < b.x + b.w && b.x + eps < a.x + a.w && a.y + eps < b.y + b.h && b.y + eps < a.y + a.h), `${a.status} drawn over ${b.status}`);
  assert.deepEqual(MAP_AREAS.map((a) => a.status).sort(), ['Building', 'In review', 'Live', 'Needs your input', 'Queued', 'Ready to launch', 'Requested', 'Rework']);
});

test('the routes are drawn as arrows for every way the code moves a ticket between stages, green forward and red back, and none from Requested straight to Queued (SP-334, SP-374)', () => {
  const routes = MAP_DETOURS.map((d) => `${d.kind}: ${d.from} -> ${d.to}`).sort();
  assert.deepEqual(routes, [
    'back: Building -> Needs your input',
    'back: In review -> Needs your input',
    'back: In review -> Rework',
    'forward: Building -> In review',
    'forward: In review -> Ready to launch',
    'forward: Needs your input -> Live',
    'forward: Needs your input -> Queued',
    'forward: Needs your input -> Rework',
    'forward: Queued -> Building',
    'forward: Ready to launch -> Live',
    'forward: Requested -> Needs your input',
    'forward: Rework -> Building',
  ]);
  assert.ok(!MAP_DETOURS.some((d) => d.from === 'Requested' && d.to === 'Queued'), 'every new request stops in Needs your input for "go" first');
  const at = Object.fromEntries(MAP_AREAS.map((a) => [a.status, a]));
  const inArea = ([x, y], a) => x > a.x && x < a.x + a.w && y > a.y && y < a.y + a.h;
  // Two areas share a border when they meet edge to edge along some length.
  const span = (a0, a1, b0, b1) => Math.min(a1, b1) - Math.max(a0, b0);
  const touch = (a, b) => ((a.x + a.w === b.x || b.x + b.w === a.x) && span(a.y, a.y + a.h, b.y, b.y + b.h) > 0)
    || ((a.y + a.h === b.y || b.y + b.h === a.y) && span(a.x, a.x + a.w, b.x, b.x + b.w) > 0);
  const rowLine = at.Queued.y + at.Queued.h;
  for (const d of MAP_DETOURS) {
    assert.ok(inArea(d.path[0], at[d.from]), `${d.from} -> ${d.to} starts in ${d.from}`);
    assert.ok(inArea(d.path[d.path.length - 1], at[d.to]), `${d.from} -> ${d.to} ends in ${d.to}`);
    assert.ok(d.why && d.why.length > 10, `${d.from} -> ${d.to} says when a ticket takes it`);
    if (touch(at[d.from], at[d.to])) continue;
    // Building and Needs your input, and In review and Rework, meet only at a corner: the arrow is one straight diagonal across it (SP-765, its own test).
    if (d.path.length === 2) continue;
    // Areas that do not share a border (In review meets Rework only at a corner): the arrow bends along the borders
    // between areas to get there, each bend on the line between the rows or between two columns.
    const columns = new Set(MAP_AREAS.filter((x) => x.y === 0).map((x) => x.x).filter((x) => x > 0));
    assert.ok(d.path.length > 2, `${d.from} -> ${d.to} bends to get there`);
    assert.ok(d.path.slice(1, -1).every(([x, y]) => y === rowLine || columns.has(x)), `${d.from} -> ${d.to} bends only on the borders between areas`);
  }
  // Short arrows, so each covers little of either area.
  for (const d of MAP_DETOURS) if (d.path.length === 2) assert.ok(Math.hypot(d.path[1][0] - d.path[0][0], d.path[1][1] - d.path[0][1]) <= 15, `${d.from} -> ${d.to} is short`);
});

test('the green arrows are drawn after every red one, and the red arrows leaving Building and In review start at one angle (SP-666)', () => {
  const kinds = [...renderDetours().matchAll(/<g class="detour detour-(forward|back)"/g)].map((m) => m[1]);
  assert.equal(kinds.length, MAP_DETOURS.length);
  assert.ok(kinds.includes('back') && kinds.includes('forward'));
  assert.ok(kinds.lastIndexOf('back') < kinds.indexOf('forward'), 'every green group comes after every red group, so green paints on top');
  const slope = (d) => { const [[x0, y0], [x1, y1]] = d.path; return (y1 - y0) / (x1 - x0); };
  const firsts = MAP_DETOURS.filter((d) => d.kind === 'back' && (d.from === 'Building' || d.from === 'In review'));
  assert.equal(firsts.length, 3);
  for (const d of firsts) assert.equal(slope(d), slope(firsts[0]), `${d.from} -> ${d.to} first stretch`);
});

test('the red arrows are three straight segments: one horizontal line and two 45 degree diagonals, with two arrowheads and the counts clear of them (SP-765)', () => {
  const at = Object.fromEntries(MAP_AREAS.map((a) => [a.status, a]));
  const back = (from, to) => MAP_DETOURS.find((d) => d.kind === 'back' && d.from === from && d.to === to).path;
  const corner = [at.Building.x, at.Building.y + at.Building.h];
  for (const [status, x, y] of [['Queued', 'right', 'bottom'], ['Building', 'left', 'bottom'], ['Needs your input', 'right', 'top'], ['Rework', 'left', 'top']]) {
    const a = at[status];
    assert.deepEqual([x === 'left' ? a.x : a.x + a.w, y === 'top' ? a.y : a.y + a.h], corner, `${status} has the corner`);
  }
  const left = back('Building', 'Needs your input');
  const right = back('In review', 'Rework');
  const long = back('In review', 'Needs your input');
  assert.equal(left.length, 2);
  assert.equal(right.length, 2);
  const length = ([[x0, y0], [x1, y1]]) => Math.hypot(x1 - x0, y1 - y0);
  for (const [name, p] of [['left', left], ['right', right]]) {
    assert.equal(p[1][0] - p[0][0], -(p[1][1] - p[0][1]), `the ${name} diagonal is at 45 degrees, down to the left`);
    assert.ok(p[1][1] > p[0][1], `the ${name} diagonal goes down`);
  }
  assert.ok(Math.abs(length(left) - length(right)) < 1e-9, 'the two diagonals are the same length');
  // Each diagonal passes through its end of the horizontal line.
  const [[hx0, hy], [hx1, hy1]] = long.slice(1, 3);
  assert.equal(hy, hy1, 'the middle stretch is horizontal');
  assert.equal(hy, corner[1], 'along the border between the rows');
  const onLine = ([[x0, y0], [x1, y1]], [px, py]) => Math.abs((x1 - x0) * (py - y0) - (y1 - y0) * (px - x0)) < 1e-9;
  assert.ok(onLine(left, [hx1, hy]), 'the left diagonal crosses the horizontal line\'s left end');
  assert.ok(onLine(right, [hx0, hy]), 'the right diagonal crosses its right end');
  assert.deepEqual(long[0], right[0], 'the long route starts where the right diagonal does');
  assert.deepEqual(long[long.length - 1], left[1], 'and ends where the left diagonal does: one arrowhead shows');
  assert.deepEqual(long.slice(0, 2).map((p) => p[0] + p[1]), [right[0][0] + right[0][1], right[0][0] + right[0][1]], 'its first stretch lies along the right diagonal');
  assert.equal(long.length, 4);
  // The counts stand left of the arrowheads.
  const css = readFileSync(WEB('app.css'), 'utf8');
  for (const [status, path] of [['Needs your input', left], ['Rework', right]]) {
    const a = at[status];
    const share = Number(new RegExp(`\\n\\.map-area\\[data-area="${status}"\\] h2 \\{ padding-right: (\\d+)%; padding-left: \\d+%; \\}`).exec(css)?.[1]) / 100;
    assert.ok(a.x + a.w - share * a.w < headBox(path).left - 0.5, `the arrow does not cover ${status}'s count`);
  }
});

test('the detours SVG: in map units over the map, one titled group per route, the head pointing along the last stretch, and a line under the map (SP-334)', () => {
  const svg = renderDetours();
  assert.match(svg, /^<svg class="map-detours" viewBox="0 0 160 100" role="group" aria-label="Routes: Requested to Needs your input; [^"]+">/);
  const groups = [...svg.matchAll(/<g class="detour detour-(forward|back)" data-from="([^"]+)" data-to="([^"]+)" tabindex="0" role="button" aria-label="[^"]+: open its help"><title>([^<]+)<\/title><path class="detour-line" d="([^"]+)"\/><path class="detour-head" d="([^"]+)"\/><\/g>/g)];
  assert.equal(groups.length, MAP_DETOURS.length);
  assert.ok(groups.some((g) => /^Requested → Needs your input: /.test(g[4])));
  assert.doesNotMatch(svg, /style="/);
  // A rightward arrow from (33, 58) to (43, 58): the line stops at the head's base, the head points right.
  const { line, head } = detourPathData([[33, 58], [43, 58]]);
  assert.equal(line, 'M33 58 L40.4 58');
  assert.equal(head, 'M43 58 L40.4 59.8 L40.4 56.2 Z');
  const up = detourPathData([[70, 37.5], [70, 28]]);
  assert.match(up.head, /^M70 28 L/);
  const html = renderConsole(null, CONSOLE_NOW);
  assert.ok(html.indexOf('<svg class="map-detours"') > html.lastIndexOf('<section class="map-area"'), 'drawn after the areas, so over their backgrounds');
  assert.ok(html.includes(`<p class="map-detours-key quiet">${DETOURS_KEY}</p>`));
  assert.ok(html.indexOf('map-detours-key') < html.indexOf('class="console-map"'), 'the instructions come before the map');
  assert.equal(html.split('map-detours-key').length, 2, 'the instructions appear once');
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /\.map-detours \{ position: absolute; inset: 0;[^}]*z-index: 1;[^}]*pointer-events: none; \}/);
  assert.match(css, /\.console-map \.tile \{[^}]*z-index: 2; \}/, 'tiles sit over the arrows');
  assert.match(css, /\.console-map \.tile\.more\[open\] \{ z-index: 4; \}/, 'an open More list rises over the other tiles and the link icons (z-index 3)');
  assert.match(css, /\.map-detours \.detour \{ --detour: var\(--map-arrow-forward\);/, 'forward is green');
  assert.match(css, /\.map-detours \.detour-back \{ --detour: var\(--map-arrow-back\); \}/, 'back is red');
  assert.match(css, /--map-arrow-forward: #16a34a;/);
  assert.match(css, /--map-arrow-back: #dc2626;/);
  assert.match(css, /@media \(max-width: 700px\) \{[\s\S]*?\.map-detours, \.map-detours-key \{ display: none; \}/, 'a stacked phone view has no map for arrows to cross');
});

test('in Queued the next to build sits nearest the exit toward Building, the rest in build order; the same answer always draws the same places (SP-333)', () => {
  const queued = MAP_AREAS.find((a) => a.status === 'Queued');
  const tickets = ['AL-1', 'AL-2', 'AL-3', 'AL-4'].map((id) => consoleTicket({ id }));
  const placed = placeArea(queued, tickets, CONSOLE_NOW);
  const first = placed.tiles[0];
  assert.equal(first.ticket.id, 'AL-1');
  assert.equal(first.col, placed.grid.cols - 1, 'the right-hand column, toward Building');
  assert.equal(first.row, 0);
  assert.deepEqual(placed.tiles.map((t) => t.ticket.id), ['AL-1', 'AL-2', 'AL-3', 'AL-4']);
  for (let i = 1; i < placed.tiles.length; i++) assert.ok(placed.tiles[i].col <= placed.tiles[i - 1].col, 'each later one no nearer the exit');
  assert.equal(renderConsole({ projects: [ALPHA], tickets }, CONSOLE_NOW), renderConsole({ projects: [ALPHA], tickets }, CONSOLE_NOW));
  const slots = new Set(placed.tiles.map((t) => `${t.col},${t.row}`));
  assert.equal(slots.size, tickets.length, 'no two tiles in one place');
});

test('in Building and In review a tile drifts toward the exit the longer it sits; a stuck one is pressed against it (SP-333)', () => {
  const building = MAP_AREAS.find((a) => a.status === 'Building');
  const review = MAP_AREAS.find((a) => a.status === 'In review');
  const ago = (h) => new Date(CONSOLE_NOW - h * 3_600_000).toISOString();
  assert.equal(driftOf(consoleTicket({ status: 'Building', stageSince: ago(0) }), CONSOLE_NOW), 0);
  assert.equal(driftOf(consoleTicket({ status: 'Building', stageSince: ago(1.5) }), CONSOLE_NOW), 0.5);
  assert.equal(driftOf(consoleTicket({ status: 'Building', stageSince: ago(30) }), CONSOLE_NOW), 1, 'never past the exit');
  assert.equal(driftOf(consoleTicket({ status: 'In review', stageSince: ago(3) }), CONSOLE_NOW), 0.5);
  assert.equal(driftOf(consoleTicket({ status: 'Queued', stageSince: ago(3) }), CONSOLE_NOW), 0, 'only the two drift areas drift');
  const fresh = consoleTicket({ id: 'AL-1', status: 'Building', stageSince: ago(0) });
  const stuck = consoleTicket({ id: 'AL-2', status: 'Building', stageSince: ago(5) });
  const b = placeArea(building, [fresh, stuck], CONSOLE_NOW);
  const col = (id) => b.tiles.find((t) => t.ticket.id === id).col;
  assert.equal(col('AL-2'), b.grid.cols - 1, 'stuck: against the exit toward In review');
  assert.equal(col('AL-1'), 0, 'just in: at the entrance');
  // In review leaves downward, toward Ready to launch.
  const r = placeArea(review, [consoleTicket({ id: 'AL-3', status: 'In review', stageSince: ago(9) })], CONSOLE_NOW);
  assert.equal(r.tiles[0].row, r.grid.rows - 1);
  // A full line pushes the next one to the nearest line with room, never onto another tile.
  const many = Array.from({ length: 6 }, (_, i) => consoleTicket({ id: `AL-${10 + i}`, status: 'Building', stageSince: ago(9) }));
  const crowd = placeArea(building, many, CONSOLE_NOW);
  assert.equal(new Set(crowd.tiles.map((t) => `${t.col},${t.row}`)).size, crowd.tiles.length);
});

// ── The oldest task sits nearest the exit, however new they all are (SP-793) ──

test('Number times (the pipeline video) and date-text times give the same places, overflow included (SP-793)', () => {
  const key = (placed) => JSON.stringify([placed.tiles.map((t) => [t.ticket.id, t.col, t.row]), placed.more && [placed.more.col, placed.more.row, placed.more.hidden.map((t) => t.id)]]);
  for (const status of ['In review', 'Building']) {
    const area = MAP_AREAS.find((a) => a.status === status);
    for (const count of [3, 12, 60]) {
      const ages = Array.from({ length: count }, (_, i) => ((i * 37) % 400) + 1);
      const make = (asNumber) => ages.map((m, i) => consoleTicket({ id: `AL-${100 + i}`, status, stageSince: asNumber ? CONSOLE_NOW - m * 60_000 : new Date(CONSOLE_NOW - m * 60_000).toISOString() }));
      const text = placeArea(area, make(false), CONSOLE_NOW);
      const num = placeArea(area, make(true), CONSOLE_NOW);
      assert.equal(key(num), key(text), `${status}, ${count} tasks: number times place like date text`);
      if (count === 60) assert.ok(num.more, 'the overflow case really overflows');
    }
  }
  assert.equal(driftOf(consoleTicket({ status: 'Building', stageSince: CONSOLE_NOW - 1.5 * 3_600_000 }), CONSOLE_NOW), 0.5, 'drift reads a number time');
});

test('In review and Building read from the newest task to the oldest, ending nearest the exit, for any mix of ages (SP-793)', () => {
  const ago = (min) => new Date(CONSOLE_NOW - min * 60_000).toISOString();
  const review = MAP_AREAS.find((a) => a.status === 'In review');
  const building = MAP_AREAS.find((a) => a.status === 'Building');
  const spot = (placed, id) => placed.tiles.find((t) => t.ticket.id === id);
  const make = (status, minutes) => minutes.map((m, i) => consoleTicket({ id: `AL-${100 + i}`, status, stageSince: m === null ? null : ago(m) }));
  // The report: 8, 11, 35 and 40 minutes in review.
  const four = placeArea(review, make('In review', [40, 8, 35, 11]), CONSOLE_NOW);
  assert.deepEqual(four.tiles.map((t) => [t.ticket.id, t.row, t.col]).sort(), [['AL-100', 1, 1], ['AL-101', 0, 0], ['AL-102', 1, 0], ['AL-103', 0, 1]], '8 then 11 on top, 35 then 40 below');
  // One alone, and three new ones.
  assert.equal(placeArea(review, make('In review', [5]), CONSOLE_NOW).tiles[0].row, 0, 'one new task alone: the top row');
  const late = placeArea(review, make('In review', [7 * 60]), CONSOLE_NOW);
  assert.equal(late.tiles[0].row, late.grid.rows - 1, 'one past six hours: the bottom row');
  assert.equal(late.tiles[0].col, late.grid.cols - 1, 'and at the right of it');
  const three = placeArea(review, make('In review', [30, 10, 20]), CONSOLE_NOW);
  assert.deepEqual([spot(three, 'AL-101'), spot(three, 'AL-102')].map((t) => [t.row, t.col]), [[0, 0], [0, 1]], 'the two newest on top');
  assert.deepEqual([spot(three, 'AL-100').row, spot(three, 'AL-100').col], [1, 1], 'the oldest at the bottom right');
  // Building: one new task alone is in the left column, one past three hours in the right.
  const bNew = placeArea(building, make('Building', [5]), CONSOLE_NOW);
  assert.equal(bNew.tiles[0].col, 0);
  const bOld = placeArea(building, make('Building', [4 * 60]), CONSOLE_NOW);
  assert.equal(bOld.tiles[0].col, bOld.grid.cols - 1);
  assert.equal(bOld.tiles[0].row, bOld.grid.rows - 1, 'a column fills from the bottom');
  // Every count from 1 to 12, in several mixes of ages, in any arrival order.
  const mixes = {
    new: (n) => Array.from({ length: n }, (_, i) => 1 + i * 7),
    old: (n) => Array.from({ length: n }, (_, i) => 7 * 60 + i * 30),
    mixed: (n) => Array.from({ length: n }, (_, i) => [3, 50, 200, 400, 20, 700, 90, 5, 130, 380, 1000, 10][i]),
    same: (n) => Array.from({ length: n }, () => 15),
    unknown: (n) => Array.from({ length: n }, (_, i) => (i % 3 === 0 ? null : 10 + i)),
  };
  for (const [area, key] of [[review, (t) => [t.row, t.col]], [building, (t) => [t.col, t.row]]]) {
    for (const [name, mix] of Object.entries(mixes)) {
      for (let n = 1; n <= 12; n++) {
        const tickets = make(area.status, mix(n));
        const reversed = tickets.slice().reverse();
        const placed = placeArea(area, tickets, CONSOLE_NOW);
        const shape = (p) => JSON.stringify(p.tiles.map((t) => [t.ticket.id, t.col, t.row]).sort());
        assert.equal(shape(placeArea(area, reversed, CONSOLE_NOW)), shape(placed), `${area.status} ${name} ${n}: arrival order changes nothing`);
        assert.equal(new Set(placed.tiles.map((t) => `${t.col},${t.row}`)).size, placed.tiles.length, `${area.status} ${name} ${n}: no shared place`);
        assert.equal(placed.tiles.length + (placed.more?.hidden.length ?? 0), n);
        const age = (t) => (t.ticket.stageSince ? CONSOLE_NOW - Date.parse(t.ticket.stageSince) : -Infinity);
        for (const x of placed.tiles) {
          assert.ok(x.col >= 0 && x.col < placed.grid.cols && x.row >= 0 && x.row < placed.grid.rows, 'inside the grid');
          for (const y of placed.tiles) {
            if (age(x) <= age(y)) continue;
            const [xa, xb] = key(x);
            const [ya, yb] = key(y);
            assert.ok(xa > ya || (xa === ya && xb > yb), `${area.status} ${name} ${n}: ${x.ticket.id} is older than ${y.ticket.id} and must come after it`);
          }
        }
      }
    }
  }
});

test('In review and Building tiles keep the newest-to-oldest order while they glide: at the start, part way and at the end (SP-793)', () => {
  const review = MAP_AREAS.find((a) => a.status === 'In review');
  const building = MAP_AREAS.find((a) => a.status === 'Building');
  const lists = {
    new: (n) => Array.from({ length: n }, (_, i) => 1 + i * 7),
    mixed: (n) => Array.from({ length: n }, (_, i) => [3, 50, 200, 400, 20, 700, 90, 5, 130, 380, 1000, 10][i]),
    old: (n) => Array.from({ length: n }, (_, i) => 100 + i * 10),
    hours: (n) => Array.from({ length: n }, (_, i) => 60 + i * 10),
    same: (n) => Array.from({ length: n }, () => 15),
  };
  // A seeded shuffle, so a failure can be run again.
  let seed = 793;
  const random = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const sets = [];
  for (const [name, mix] of Object.entries(lists)) for (let n = 1; n <= 12; n++) sets.push([`${name} ${n}`, mix(n)]);
  for (let k = 0; k < 400; k++) sets.push([`random ${k}`, Array.from({ length: 2 + Math.floor(random() * 5) }, () => 1 + Math.floor(random() * 500))]);
  for (const area of [review, building]) {
    for (const [name, minutes] of sets) {
      const tickets = minutes.map((m, i) => consoleTicket({ id: `AL-${100 + i}`, status: area.status, stageSince: new Date(CONSOLE_NOW - m * 60_000).toISOString() }));
      const placed = placeArea(area, tickets, CONSOLE_NOW);
      const glides = glidesOf(area, placed, CONSOLE_NOW);
      const along = area.exit === 'right' ? 'col' : 'row';
      const lane = area.exit === 'right' ? 'row' : 'col';
      const sizeShare = area.exit === 'right' ? placed.grid.size / area.w : placed.grid.size / area.h;
      const age = (g) => CONSOLE_NOW - Date.parse(g.ticket.stageSince);
      const longest = Math.max(0, ...glides.map((g) => g.ms));
      for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
        const at = (g) => (g.ms ? g.from + (g.to - g.from) * Math.min(1, (frac * longest) / g.ms) : g.to);
        for (const a of glides) {
          for (const b of glides) {
            if (a === b) continue;
            if (age(a) > age(b)) assert.ok(at(a) >= at(b) - 0.003, `${area.status} ${name} at ${frac}: ${a.ticket.id} is older than ${b.ticket.id} and must not be further from the exit`);
            const spot = (g) => placed.tiles.find((t) => t.ticket === g.ticket);
            if (spot(a)[lane] === spot(b)[lane] && age(a) > age(b)) assert.ok(at(a) - at(b) >= sizeShare - 0.003, `${area.status} ${name} at ${frac}: ${a.ticket.id} and ${b.ticket.id} do not overlap`);
          }
        }
      }
      assert.ok(along);
    }
  }
});

test('when In review or Building overflows, "+N More" is at the top left and holds the newest (SP-793)', () => {
  for (const status of ['In review', 'Building']) {
    const area = MAP_AREAS.find((a) => a.status === status);
    const tickets = Array.from({ length: 60 }, (_, i) => consoleTicket({ id: `AL-${i + 1}`, status, stageSince: new Date(CONSOLE_NOW - (i + 1) * 60_000).toISOString() }));
    const placed = placeArea(area, tickets, CONSOLE_NOW);
    assert.deepEqual([placed.more.col, placed.more.row], [0, 0], `${status}: top left`);
    const oldestHidden = Math.max(...placed.more.hidden.map((t) => CONSOLE_NOW - Date.parse(t.stageSince)));
    const newestShown = Math.min(...placed.tiles.map((t) => CONSOLE_NOW - Date.parse(t.ticket.stageSince)));
    assert.ok(oldestHidden < newestShown, `${status}: everything in the list is newer than every tile shown`);
    const places = new Set(placed.tiles.map((t) => `${t.col},${t.row}`));
    assert.equal(places.size, placed.tiles.length);
    assert.ok(!places.has('0,0'), 'nothing under the More tile');
    assert.equal(placed.tiles.length + placed.more.hidden.length, 60);
  }
});

test('a filling area shrinks its tiles, and past what it holds shows "+N More" with the rest; a crowd of tickets never spill out of the area (SP-333)', () => {
  const queued = MAP_AREAS.find((a) => a.status === 'Queued');
  const one = placeArea(queued, [consoleTicket()], CONSOLE_NOW);
  assert.equal(one.grid.size, TILE_MAX);
  const many = Array.from({ length: 150 }, (_, i) => consoleTicket({ id: `AL-${i + 1}` }));
  const full = placeArea(queued, many, CONSOLE_NOW);
  assert.equal(full.grid.size, TILE_MIN);
  assert.ok(full.more, 'a "+N more" tile');
  assert.equal(full.tiles.length + full.more.hidden.length, 150, 'every ticket is shown or in the more list');
  assert.equal(full.tiles.length + 1, full.grid.cols * full.grid.rows);
  assert.equal(full.more.hidden[0].id, `AL-${full.tiles.length + 1}`, 'the last in build order go in it');
  for (const slot of [...full.tiles, full.more]) {
    const { x, y, size } = slotShare(queued, full.grid, slot);
    assert.ok(x >= 0 && x + size <= 1, 'inside the area across');
    assert.ok(y >= 0 && y + size * queued.w / queued.h <= 1.0001, 'inside the area down');
  }
  const html = renderConsole({ projects: [ALPHA], tickets: many.map((t) => ({ ...t, status: 'Queued' })) }, CONSOLE_NOW);
  const n = full.more.hidden.length;
  assert.match(html, new RegExp(`<details class="tile more opens-right opens-down tile-tiny" data-stage="Queued"[^>]*><summary aria-label="${n} more in Queued">\\+${n} More</summary><ul class="more-list"><li><a href="/t/AL-${full.tiles.length + 1}">`));
  assert.match(html, /<a class="tile tile-tiny" data-x=/);
  assert.equal(tileSizeClass(TILE_MAX), '');
  assert.equal(tileSizeClass(TILE_COMPACT - 0.5), 'tile-compact');
  assert.equal(tileSizeClass(TILE_TINY - 0.5), 'tile-tiny');
});

test('a "+N More" list opens toward the middle of the map, so Requested\'s, at the far left, and Live\'s, at the bottom, stay on screen (SP-333)', () => {
  const many = (status) => Array.from({ length: 200 }, (_, i) => consoleTicket({ id: `AL-${i + 1}`, status, stageSince: new Date(CONSOLE_NOW - 3_600_000).toISOString() }));
  const opens = {};
  for (const area of MAP_AREAS) {
    const placed = placeArea(area, many(area.status), CONSOLE_NOW);
    assert.ok(placed.more, `${area.status} overflows at 60`);
    opens[area.status] = moreOpens(area, placed.grid, placed.more);
    // The tile's left edge, as a share of the map: an anchored-left list starts there, an anchored-right one ends at its right edge.
    const { x, size } = slotShare(area, placed.grid, placed.more);
    const left = (area.x + x * area.w) / MAP_UNITS.width;
    const right = left + size * area.w / MAP_UNITS.width;
    // At the map's narrowest (60rem) the 22rem list must fit on the side it opens toward.
    if (opens[area.status].includes('opens-right')) assert.ok((1 - left) * 60 >= 22, `${area.status} opens right with room`);
    else assert.ok(right * 60 >= 22, `${area.status} opens left with room`);
    // And the list, up to 15rem tall, fits above or below it on the map (60rem wide, so 37.5rem tall).
    const tall = 60 * MAP_UNITS.height / MAP_UNITS.width;
    const topAt = (area.y + slotShare(area, placed.grid, placed.more).y * area.h) / MAP_UNITS.height;
    const bottomAt = topAt + placed.grid.size / MAP_UNITS.height;
    if (opens[area.status].includes('opens-up')) assert.ok(topAt * tall >= 15, `${area.status} opens up with room`);
    else assert.ok((1 - bottomAt) * tall >= 15, `${area.status} opens down with room`);
  }
  assert.equal(opens.Requested, 'opens-right opens-up', 'far left, low: rightward and up');
  assert.match(opens.Live, /opens-right opens-up/);
  // Ready to launch's More tile is its top row (its exit is down), which now starts at 50, so it sits below the map's middle: its list opens up, over In review.
  assert.match(opens['Ready to launch'], /opens-up/);
  assert.match(opens.Queued, /opens-down/);
  const html = renderConsole({ projects: [ALPHA], tickets: many('Requested') }, CONSOLE_NOW);
  assert.match(html, /<details class="tile more opens-right opens-up tile-tiny" data-stage="Requested"/);
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /\.tile\.more\.opens-right \.more-list \{ left: 0; \}/);
  assert.match(css, /\.tile\.more\.opens-up \.more-list \{ bottom: 100%;/);
  assert.doesNotMatch(/\.tile\.more \.more-list \{[^}]*\}/.exec(css)[0], /right: 0|top: 100%/, 'the base list is anchored by its direction only');
});

test('a Ready to launch tile says "Ready", or "Merging" once his merge word stands; other stages are unchanged', () => {
  const ready = renderConsoleTile(consoleTicket({ status: 'Ready to launch', mergeStands: false }), ALPHA, CONSOLE_NOW);
  assert.match(ready, /<span class="fact stage" data-stage="Ready to launch" title="Ready to launch">Ready<\/span>/);
  assert.match(ready, /aria-label="[^"]*Ready to launch;/);
  const merging = renderConsoleTile(consoleTicket({ status: 'Ready to launch', mergeStands: true }), ALPHA, CONSOLE_NOW);
  assert.match(merging, /data-stage="Ready to launch" title="Ready to launch, merging">Merging<\/span>/);
  assert.match(merging, /aria-label="[^"]*Ready to launch \(merging\);/);
  assert.match(renderConsoleTile(consoleTicket({ status: 'Needs your input', mergeStands: true }), ALPHA, CONSOLE_NOW), /data-stage="Needs your input" title="Needs your input">Needs Input<\/span>/);
  assert.match(renderConsoleTile(consoleTicket({ status: 'Queued', answerIn: true }), ALPHA, CONSOLE_NOW), /<span class="fact stage" data-stage="Queued" title="Queued, round 1">Round 1<\/span>/);
});

test('a Needs your input tile says "Needs Input", then "Feedback Received" in green once his answer is in (SP-751)', () => {
  const waiting = renderConsoleTile(consoleTicket({ status: 'Needs your input', answerIn: false }), ALPHA, CONSOLE_NOW);
  assert.match(waiting, /<span class="fact stage" data-stage="Needs your input" title="Needs your input">Needs Input<\/span>/);
  assert.match(waiting, /aria-label="[^"]*Needs your input;/);
  assert.doesNotMatch(waiting, /feedback-in|your answer is in/);
  const answered = renderConsoleTile(consoleTicket({ status: 'Needs your input', answerIn: true }), ALPHA, CONSOLE_NOW);
  assert.match(answered, /<span class="fact stage feedback-in" data-stage="Needs your input" title="Needs your input, answer is in">Feedback Received<\/span>/);
  assert.match(answered, /aria-label="[^"]*Needs your input \(your answer is in\);/);
  assert.doesNotMatch(answered, /style=/);
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /\.tile-facts \.stage\.feedback-in \{ color: var\(--status-ok-ink\);/);
  assert.match(waiting, /<span class="tile-facts" data-fill="0\.\d+">/);
  assert.match(answered, /<span class="tile-facts" data-fill="0\.\d+">/);
});

test('a ribbon is one line in every stage: a fixed height hides what does not fit, the next change first, then the age', () => {
  const css = readFileSync(WEB('app.css'), 'utf8');
  const ribbon = /^\.tile-facts \{[^}]*\}/m.exec(css)[0];
  assert.match(ribbon, /height: var\(--tile-ribbon-height\); overflow: hidden; padding: 0 [\d.]+rem;/, 'no padding above or below: a hidden second line would show in it');
  assert.match(ribbon, /line-height: var\(--tile-ribbon-height\)/);
  assert.match(css, /\.tile-facts \.fact \{[^}]*white-space: nowrap;/);
  assert.match(css, /\.tile-facts \.stage \{ float: left;/);
  assert.match(css, /\.tile-facts \.age \{ float: right;/);
  assert.doesNotMatch(css, /\.tile-facts\.asking/, 'no two-line ribbon');
  for (const status of ['Requested', 'Needs your input', 'Queued', 'Building', 'In review', 'Rework', 'Ready to launch']) {
    const html = renderConsoleTile(consoleTicket({ status, sentBack: 11 }), ALPHA, CONSOLE_NOW);
    assert.match(html, /<span class="tile-facts" data-fill="[\d.]+"><span class="fact stage[^>]*>[^<]+<\/span><span class="fact age">[^<]+<\/span><span class="fact next">/, `${status}: stage, age, then next change`);
  }
});

test('a Live tile shows no next change, and says none aloud: it is finished (SP-333)', () => {
  const live = renderConsoleTile(consoleTicket({ status: 'Live', nextChange: null }), ALPHA, CONSOLE_NOW);
  assert.doesNotMatch(live, /class="fact next"/);
  assert.doesNotMatch(live, /next change/);
  assert.match(live, /class="fact age"/);
  assert.match(renderConsoleTile(consoleTicket({ status: 'Queued' }), ALPHA, CONSOLE_NOW), /class="fact next"/, 'in flight: still shown');
});

test('Live shows the launches the server sends, newest on the right where they arrive, each fading with age (SP-333)', () => {
  const ago = (h) => new Date(CONSOLE_NOW - h * 3_600_000).toISOString();
  const tickets = [
    consoleTicket({ id: 'AL-1', status: 'Live', stageSince: ago(20), nextChange: null }),
    consoleTicket({ id: 'AL-2', status: 'Live', stageSince: ago(1), nextChange: null }),
    consoleTicket({ id: 'AL-3', status: 'Live', stageSince: ago(30), nextChange: null }),
  ];
  const html = renderConsole({ projects: [ALPHA], tickets }, CONSOLE_NOW);
  // The server (consoleOf, on its own clock) leaves out launches over a day old; the page does not filter again on the browser's clock.
  assert.match(html, /\/t\/AL-3"/, 'sent by the server: drawn, at the fade floor');
  assert.doesNotMatch(/export function renderConsole\([\s\S]*?\n\}/.exec(renderScript())[0], /LIVE_SHOWN_MS/);
  const live = html.slice(html.indexOf('data-stage="Live" data-area'));
  assert.ok(live.indexOf('/t/AL-2"') < live.indexOf('/t/AL-1"'), 'newest first, on the right under Ready to launch, where launches arrive');
  assert.match(live, /data-fade="0\.97" href="\/t\/AL-2"/);
  assert.match(live, /data-fade="0\.42" href="\/t\/AL-1"/);
  assert.equal(liveFade(consoleTicket({ stageSince: ago(0) }), CONSOLE_NOW), 1);
  assert.equal(liveFade(consoleTicket({ stageSince: ago(24) }), CONSOLE_NOW), LIVE_FADE_FLOOR);
  assert.match(live, /data-fade="0\.3" href="\/t\/AL-3"/);
  assert.match(live, /<span class="count quiet">3<\/span>/);
});

test('the Console page: /in-flight and the stage colours drawn, a Console link beside List and Lanes, remembered for "Tasks", redrawn every beat', () => {
  const app = pageScript();
  const draw = /async function drawConsole\((?:\{[^}]*\} = \{\})?\) \{([\s\S]*?)\n\}/.exec(app)[1];
  assert.match(draw, /api\('GET', '\/in-flight'\)/);
  assert.match(draw, /api\('GET', '\/stage-colours'\)/);
  assert.match(draw, /localStorage\.setItem\(VIEW_KEY, 'console'\)/);
  assert.match(draw, /renderConsole\(shown, Date\.now\(\), \{ running: runningAreas\(lastPipeline\(\)\) \}\)\}`;[\s\S]*?placeOnMap\(\);\s*showLanesRunning\(\);/);
  assert.match(draw, /shown\.tickets\.some\(\(t\) => t\.status !== 'Live'\) \? '' : '<p class="quiet">Nothing is in flight\.<\/p>'/, 'the last day\'s launches are not work in flight');
  // Each place becomes a CSS value set from the page's code, never a style attribute.
  const place = /function placeOnMap\(\) \{([\s\S]*?)\n\}/.exec(app)[1];
  assert.match(place, /el\.style\.setProperty\(prop, el\.dataset\[key\]\)/);
  assert.match(tasksHeaderSource(app), /<div class="tasks-head title-row"><h1>\$\{escapeHtml\(title\)\}<\/h1><button type="button" class="pipeline-pod" aria-haspopup="dialog" title="Open Pipeline Status"><\/button>\$\{filed \? filedPod\(filed, uploaded\) : ''\}\$\{tabs\}<\/div>/, 'the pod then the tabs at the right of the title row, as on Board and List (SP-326, SP-650)');
  assert.match(draw, /tasksHeader\(\{\s*step: 'Console',\s*tabs: all \|\| slug \? viewSwitch\(slug, 'console'\) : '',/);
  // The view switch names all three in Title Case, the current one marked.
  const sw = /function viewSwitch\(slug, current\) \{([\s\S]*?)\n\}/.exec(app)[1];
  assert.match(sw, /const views = \[\['console', 'Console', '\/console'\], \['list', 'List', [^\]]+\], \['lanes', 'Lanes', [^\]]+\]\]/);
  assert.match(sw, /<nav class="tabs" aria-label="View">/, 'a tab bar (UI_DOCTRINE 5, SP-322), not a segmented control');
  assert.match(sw, /v === current \? ' aria-current="page"' : ''/);
  assert.match(/async function drawProject\(([^)]*)\) \{([\s\S]*?)\n\}/.exec(app)[2], /tabs: viewSwitch\(board\.project, view\),/);
  // "Tasks" in the header reopens the Console when it was chosen last.
  assert.match(app, /await drawTasks\(savedTasksView\(\)\);/);
  assert.match(/async function drawTasks\(view, opts = \{\}\) \{([\s\S]*?)\n\}/.exec(app)[1], /if \(view === 'console'\) \{\s*history\.replaceState\(null, '', '\/console'\);\s*return drawConsole\(\{ adding: opts\.adding \}\);/);
  // The minute's beat draws it again whether or not the answer changed, so "in 12 min" counts down.
  assert.match(app, /lastDrawn = \{ address: here\(\), reads, ticking: true \}/);
  assert.match(app, /const changed = drawn\.ticking \|\|/);
  // That beat does not read every answer first only to throw it away: one read of /in-flight a minute, not two.
  const refresh = /async function refreshPage\(\) \{[\s\S]*?\n\}/.exec(app)[0];
  assert.match(refresh, /const paths = drawn\.ticking \? \[\] : \[\.\.\.drawn\.reads\]\.map\(\(\[path\]\) => path\);\s*const answers = await Promise\.allSettled\(paths\.map/);
});

test('the Console map\'s look: areas at 20% of their colour, a set stage colour taking over, the map one shape that scales, a narrow screen stacked (SP-333)', () => {
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /\.console-map \{[^}]*aspect-ratio: 160 \/ 100;/);
  assert.match(css, /\.map-area \{[^}]*background: color-mix\(in srgb, var\(--area\) 20%, var\(--bg-surface\)\);/);
  assert.match(css, /\.map-area\.coloured \{ --area: var\(--stage-border\); \}/);
  for (const a of MAP_AREAS.filter((x) => x.status !== 'Requested')) assert.match(css, new RegExp(`\\.map-area\\[data-area="${a.status}"\\] \\{ --area: var\\(--map-[a-z-]+\\); \\}`));
  assert.match(css, /\.console-map \.tile \{[^}]*left: calc\(var\(--at-x\) \* 100%\);[^}]*width: calc\(var\(--at-size\) \* 100%\);[^}]*aspect-ratio: 1;/);
  assert.match(css, /@media \(max-width: 700px\) \{[\s\S]*?\.map-area \{ position: static;/);
  // The dim of a Features pick comes after Live's fade, so a picked feature still dims a Live tile.
  // A Live tile's fade (.console-map .tile[data-fade]) is three selectors deep, so the map's dim is too, and comes after it: a pick dims a Live tile.
  assert.match(css, /\n\.console-map \.tile\.dimmed \{ opacity: 0\.25; \}/);
  assert.ok(css.indexOf('.console-map .tile[data-fade]') < css.indexOf('.console-map .tile.dimmed'));
});

test('the Console\'s minute redraw keeps how far across he has scrolled', () => {
  const app = pageScript();
  assert.match(app, /const SIDEWAYS = '\.console';/);
  const place = /function keepPlace\(\) \{[\s\S]*?\n\}/.exec(app)[0];
  // Read before the redraw, put back on the new columns before the page is shown.
  assert.match(place, /const across = \[\.\.\.main\.querySelectorAll\(SIDEWAYS\)\]\.map\(\(el\) => el\.scrollLeft\);/);
  assert.match(place, /restore\(\) \{[\s\S]*\[\.\.\.main\.querySelectorAll\(SIDEWAYS\)\]\.forEach\(\(el, i\) => \{ if \(i < across\.length\) el\.scrollLeft = across\[i\]; \}\);[\s\S]*window\.scrollTo\(0, y\);/);
  // The Console's map is the area that scrolls sideways on a window narrower than it.
  assert.match(renderConsole({ tickets: [], projects: [] }), /^<div class="console">/);
  assert.match(readFileSync(WEB('app.css'), 'utf8'), /\.console \{[^}]*overflow-x: auto/);
});

test('beside the work-in-progress cap: the count in flight now, marked full at the cap, nothing when unknown (SP-238)', () => {
  const cap = { key: 'wip-cap', value: '3' };
  assert.equal(capInFlightText(cap, { count: 2, ids: ['SP-1', 'SP-2'] }), '<span class="in-flight">2 in flight now.</span>');
  assert.equal(capInFlightText(cap, { count: 3, ids: ['SP-1', 'SP-2', 'SP-3'] }),
    '<span class="in-flight full">3 in flight now: full, loop-build is not claiming new tickets.</span>');
  assert.equal(capInFlightText(cap, undefined), '');
  assert.equal(capInFlightText(cap, { count: null }), '');
});

// ── The Console's feature colours (SP-234) ──────────────────────────────────

test('a ticket\'s feature is its first tag, passing over request-form; no tag, or only request-form, is no feature', () => {
  assert.equal(consoleFeature(consoleTicket({ tags: ['tracker', 'tracker-5'] })), 'tracker');
  assert.equal(consoleFeature(consoleTicket({ tags: ['request-form', 'console'] })), 'console');
  assert.equal(consoleFeature(consoleTicket({ tags: ['request-form'] })), null);
  assert.equal(consoleFeature(consoleTicket({ tags: [] })), null);
  assert.equal(consoleFeature(consoleTicket({ tags: null })), null);
  assert.equal(consoleFeature(consoleTicket({ tags: ['', '  '] })), null);
});

test('a feature\'s colour is a pure function of its tag: the same on every call, always a palette colour, and different tags usually differ', () => {
  for (const tag of ['tracker', 'console', 'onboarding', 'ünïcode', '']) {
    const i = featureColourIndex(tag);
    assert.ok(Number.isInteger(i) && i >= 0 && i < FEATURE_PALETTE.length, tag);
    assert.equal(featureColourIndex(tag), i, `${tag} keeps its colour`);
  }
  // Fixed values, so a change to the rule (which would recolour every feature) is a decision, not an accident.
  assert.deepEqual(['tracker', 'console', 'onboarding'].map(featureColourIndex), [5, 8, 6]);
  const many = Array.from({ length: 200 }, (_, i) => featureColourIndex(`feature-${i}`));
  assert.equal(new Set(many).size, FEATURE_PALETTE.length, 'the rule uses every colour');
});

test('two tiles with the same feature share a colour class; a tile with no feature keeps the plain tile', () => {
  const a = renderConsoleTile(consoleTicket({ id: 'AL-1', tags: ['tracker'] }), ALPHA, CONSOLE_NOW);
  const b = renderConsoleTile(consoleTicket({ id: 'BE-1', project: 'beta', tags: ['tracker', 'other'] }), BETA, CONSOLE_NOW);
  const n = featureColourIndex('tracker');
  for (const html of [a, b]) {
    assert.match(html, new RegExp(`^<a class="tile feature feature-${n}" data-feature="tracker" `));
    assert.match(html, /aria-label="[^"]*; feature tracker\."/);
  }
  assert.match(renderConsoleTile(consoleTicket({ tags: ['request-form'] }), ALPHA, CONSOLE_NOW), /^<a class="tile" href=/);
  assert.match(renderConsoleTile(consoleTicket({ tags: ['x'], waitingOnOperator: true }), ALPHA, CONSOLE_NOW), /^<a class="tile feature feature-\d+ waiting" data-feature="x" /);
  assert.match(renderConsoleTile(consoleTicket({ tags: ['<b>"'] }), ALPHA, CONSOLE_NOW), /data-feature="&lt;b&gt;&quot;"/);
});

test('every feature colour has its rule in app.css, in palette order, and the tile\'s text reads on it', () => {
  const css = drawnCss();
  const rules = [...css.matchAll(/^\.feature-(\d+) \{ --feature: (#[0-9a-f]{6}); \}$/gm)].map((m) => [Number(m[1]), m[2]]);
  assert.deepEqual(rules, FEATURE_PALETTE.map((c, i) => [i, c]));
  assert.match(css, /\.tile\.feature \{ background: var\(--feature\); \}/);
  assert.match(css, /\.tile\.dimmed \{ opacity: [0-9.]+; \}/);
  const ink = /--ink-primary: (#[0-9a-f]{6})/.exec(css)[1];
  for (const colour of FEATURE_PALETTE) assert.ok(contrast(ink, colour) >= 4.5, `${ink} reads on ${colour}`);
  // The facts strip stays white, so the stage colours and the quiet age read as before.
  assert.match(css, /\.tile\.feature \.tile-facts:not\(\[data-fill\]\) \{ background: #fff(?:fff)?; \}/);
});

test('the Features key lists each feature on screen with its count, most first, and nothing when there is none', () => {
  const tickets = [
    consoleTicket({ id: 'AL-1', tags: ['console'] }),
    consoleTicket({ id: 'AL-2', tags: ['tracker'] }),
    consoleTicket({ id: 'AL-3', tags: ['tracker'] }),
    consoleTicket({ id: 'AL-4', tags: ['request-form'] }),
    consoleTicket({ id: 'AL-5', tags: ['alpha'] }),
  ];
  const key = renderFeatureKey(tickets);
  assert.match(key, /^<div class="feature-key" role="group" aria-label="Features"><span class="key-title">Features<\/span>/);
  const listed = [...key.matchAll(/data-feature="([^"]+)" aria-pressed="false"[^>]*><span class="swatch" aria-hidden="true"><\/span>[^<]+<span class="count">(\d+)<\/span>/g)].map((m) => [m[1], Number(m[2])]);
  assert.deepEqual(listed, [['tracker', 2], ['alpha', 1], ['console', 1]]);
  assert.match(key, new RegExp(`class="feature-pick feature-${featureColourIndex('tracker')}" data-feature="tracker"`));
  assert.match(renderFeatureKey(tickets, 'tracker'), /data-feature="tracker" aria-pressed="true"/);
  assert.equal(renderFeatureKey([consoleTicket({ tags: ['request-form'] })]), '');
  assert.equal(renderFeatureKey(null), '');
  assert.match(renderFeatureKey([consoleTicket({ tags: ['<i>'] })]), /data-feature="&lt;i&gt;"[^>]*>.*&lt;i&gt;<span class="count">1/);
  // The key is no longer drawn over the map (SP-383): the page puts it in the row under the title.
  const map = renderConsole({ tickets, projects: [ALPHA] }, CONSOLE_NOW);
  assert.match(map, /^<div class="console">/);
  assert.doesNotMatch(map, /feature-key|feature-pick/);
});

// ── The Console's row under the title (SP-383) ───────────────────────────────

/** The template drawConsole puts in the page, from its first line to its last. */
const consoleDraw = () => /async function drawConsole\((?:\{[^}]*\} = \{\})?\) \{([\s\S]*?)\n\}/.exec(pageScript())[1];

test('the Console has a row under its title: Project picker, then the Features key (SP-383; the pod moved to the title row, SP-650)', () => {
  const draw = consoleDraw();
  assert.match(draw, /tabs: all \|\| slug \? viewSwitch\(slug, 'console'\) : '',[\s\S]*?filters: renderFilterBar\(\{\s*project: renderProjectPicker\(answer\.projects, pickedProject, \{ all: true \}\),\s*pickers: \[renderTopicPicker\(topics, heldTopic\(\)\), renderClassFilters\(answer\.classes, pickedClass\)\],\s*search: searchForm\(''\),\s*after: renderFeatureKey\(shown\.tickets\),\s*\}\),/);
  // The pod is filled and opens Pipeline Status as on List and Lanes.
  assert.match(tasksHeaderSource(pageScript()), /<dialog class="pipeline-status" aria-labelledby="pipeline-status-title">[\s\S]*<div class="pipeline-details"><\/div>/);
  assert.match(draw, /wirePipeline\(\);\s*refreshPipeline\(\);/);
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /\.tasks-bar \.feature-key \{ margin: 0; \}/);
});

test('the Console\'s row is List and Lanes\' filter bar: Project, Topic, the class filters, Search, then the Features key (SP-668)', () => {
  const draw = consoleDraw();
  for (const present of ['renderTopicPicker', 'searchForm', 'renderClassFilters', 'pickedClass', 'wireSearch();']) {
    assert.ok(draw.includes(present), `the Console draws ${present}`);
  }
  assert.match(draw, /filterByClass\(\[\{ tickets: inProject\.tickets \}\], pickedClass\)/, 'the class filters narrow the map\'s tickets');
  assert.match(draw, /pickedClass\[select\.name\] = select\.value;\s*keepPickedFilters\(\);\s*drawConsole\(\)/, 'a class filter picked here is the one List and Lanes keep');
});

test('the Project picker starts on All Projects; choosing a project leaves only its tickets on the map, its counts and its Features key (SP-383)', () => {
  const picker = renderProjectPicker([ALPHA, BETA], '', { all: true });
  assert.match(picker, /^<label class="project-picker">Project: <select name="project"><option value="" selected>All Projects<\/option><option value="alpha">Alpha<\/option><option value="beta">Beta<\/option><\/select><\/label>$/);
  assert.match(renderProjectPicker([ALPHA, BETA], 'beta', { all: true }), /<option value="">All Projects<\/option><option value="alpha">Alpha<\/option><option value="beta" selected>Beta/);
  // List and Lanes' picker is unchanged: no All Projects.
  assert.doesNotMatch(renderProjectPicker([ALPHA, BETA], 'alpha'), /All Projects|value=""/);
  const answer = {
    projects: [ALPHA, BETA],
    tickets: [
      consoleTicket({ id: 'AL-1', tags: ['console'] }),
      consoleTicket({ id: 'AL-2', status: 'Building', tags: ['console'] }),
      consoleTicket({ id: 'BE-1', project: 'beta', tags: ['mail'] }),
      consoleTicket({ id: 'BE-2', project: 'beta', status: 'Odd status', tags: ['mail'] }),
    ],
  };
  const all = consoleForProject(answer, '');
  assert.deepEqual(all.tickets.map((t) => t.id), ['AL-1', 'AL-2', 'BE-1', 'BE-2']);
  assert.deepEqual(consoleForProject(answer, 'gone').tickets.map((t) => t.id), ['AL-1', 'AL-2', 'BE-1', 'BE-2'], 'a project not in the answer is All Projects');
  const beta = consoleForProject(answer, 'beta');
  assert.deepEqual(beta.tickets.map((t) => t.id), ['BE-1', 'BE-2']);
  assert.deepEqual(beta.projects, [ALPHA, BETA], 'every project stays in the picker');
  const map = renderConsole(beta, CONSOLE_NOW);
  assert.doesNotMatch(map, /AL-1|AL-2/);
  assert.match(map, /href="\/t\/BE-1"/);
  assert.match(map, /<section class="console-other"><h2>Other Statuses<\/h2>[\s\S]*BE-2/);
  assert.match(map, /data-area="Queued"[^>]*><h2><button type="button" class="stage-name" aria-haspopup="dialog">Queued<\/button><span class="count quiet">1<\/span>/);
  assert.match(map, /data-area="Building"[^>]*><h2><button type="button" class="stage-name" aria-haspopup="dialog">Building<\/button><span class="count quiet">0<\/span>/);
  const key = renderFeatureKey(beta.tickets);
  assert.match(key, /data-feature="mail"/);
  assert.match(key, /<span class="count">2<\/span>/);
  assert.doesNotMatch(key, /data-feature="console"/);
  // The page filters before it draws, and draws the map, the empty line and the key from that.
  const draw = consoleDraw();
  assert.match(draw, /const inProject = consoleForProject\(answer, pickedProject\);/);
  assert.ok(draw.indexOf('consoleForProject(answer, pickedProject)') < draw.indexOf('main.innerHTML'));
});

test('the Console\'s project is the one List and Lanes remember: read on every draw, saved on a change (SP-668)', () => {
  const app = pageScript();
  const draw = consoleDraw();
  assert.match(app, /\nlet pickedProject = '';/);
  assert.match(draw, /pickedProject = answer\.projects\.some\(\(p\) => p\.slug === project\) \? project : '';/);
  assert.match(draw, /pickedProject = e\.target\.value;[\s\S]*localStorage\.setItem\(PROJECT_KEY, picked \? picked\.slug : ALL_PROJECTS\);[\s\S]*localStorage\.setItem\(PROJECT_NAME_KEY, picked \? picked\.name : 'All Projects'\);[\s\S]*showProject\(\);\s*route\(\);/);
  // After a project change the Features key is drawn afresh; a pick it no longer lists is released.
  assert.match(draw, /slideTiles\(before\);\s*showFeaturePick\(\);\s*$/);
  const show = /function showFeaturePick\(\) \{([\s\S]*?)\n\}/.exec(app)[1];
  assert.match(show, /if \(!picks\.some\(\(b\) => b\.dataset\.feature === pickedFeature\)\) pickedFeature = null;/);
  assert.match(show, /main\.querySelectorAll\('\.feature-pick'\)/);
});

test('a "+N More" tile names the features of the tickets it holds, so a pick dims it only when none of them match (SP-333)', () => {
  assert.equal(moreFeatures([consoleTicket({ tags: ['Board'] }), consoleTicket({ tags: [] }), consoleTicket({ tags: ['Board'] }), consoleTicket({ tags: ['Mail'] })]), 'Board\nMail');
  assert.equal(moreFeatures([consoleTicket({ tags: [] })]), '', 'no feature: an empty list, which every pick dims');
  assert.equal(moreFeatures(null), '');
  const many = Array.from({ length: 60 }, (_, i) => consoleTicket({ id: `AL-${i + 1}`, status: 'Queued', tags: i === 59 ? ['Mail'] : ['Board'] }));
  const html = renderConsole({ projects: [ALPHA], tickets: many }, CONSOLE_NOW);
  assert.match(html, /<details class="tile more[^"]*" data-stage="Queued" data-features="Board\nMail" data-x=/);
});

test('a click on a feature in the key dims every other tile, a second click shows them all, and the minute redraw keeps the pick', () => {
  const app = pageScript();
  const draw = /async function drawConsole\((?:\{[^}]*\} = \{\})?\) \{([\s\S]*?)\n\}/.exec(app)[1];
  assert.match(draw, /pickedFeature = pickedFeature === b\.dataset\.feature \? null : b\.dataset\.feature;/);
  assert.match(draw, /slideTiles\(before\);\s*showFeaturePick\(\);\s*$/, 'the pick is put back after every draw');
  const show = /function showFeaturePick\(\) \{([\s\S]*?)\n\}/.exec(app)[1];
  assert.match(show, /tile\.classList\.toggle\('dimmed', pickedFeature !== null && !has\)/);
  // A "+N More" tile dims only when none of the tickets it holds is the picked feature.
  assert.match(show, /const has = tile\.dataset\.features !== undefined\s*\? tile\.dataset\.features\.split\('\\n'\)\.includes\(pickedFeature\)\s*: tile\.dataset\.feature === pickedFeature;/);
  assert.match(show, /b\.setAttribute\('aria-pressed', String\(b\.dataset\.feature === pickedFeature\)\)/);
  assert.match(show, /if \(!picks\.some\(\(b\) => b\.dataset\.feature === pickedFeature\)\) pickedFeature = null;/);
});

// ── Build running: the Building area pulses and its tiles glide (SP-365) ─────

test('the glide: a tile starts where its time in Building puts it and reaches the exit at three hours; one past three hours does not move (SP-365)', () => {
  const building = MAP_AREAS.find((a) => a.status === GLIDE_AREA);
  const ago = (h) => new Date(CONSOLE_NOW - h * 3_600_000).toISOString();
  const glideFor = (hours) => {
    const placed = placeArea(building, [consoleTicket({ status: 'Building', stageSince: ago(hours) })], CONSOLE_NOW);
    const entrance = slotShare(building, placed.grid, { col: 0, row: 0 }).x;
    // The exit line: where the tile's right edge meets the far side of the area's room (1.5 units of padding, AREA_PAD).
    const exit = Math.round(((building.w - 1.5 - placed.grid.size) / building.w) * 10_000) / 10_000;
    assert.ok(exit >= slotShare(building, placed.grid, { col: placed.grid.cols - 1, row: 0 }).x, 'never short of the last slot');
    return { glide: glidesOf(building, placed, CONSOLE_NOW)[0], entrance, exit };
  };
  const fresh = glideFor(0);
  assert.ok(fresh.exit > fresh.entrance, 'Building is wide enough to cross');
  assert.deepEqual(fresh.glide, { ticket: fresh.glide.ticket, from: fresh.entrance, to: fresh.exit, ms: DRIFT_FULL_MS.Building });
  const half = glideFor(1.5);
  assert.ok(Math.abs(half.glide.from - (half.entrance + half.exit) / 2) < 0.001, 'an hour and a half in: halfway across');
  assert.equal(half.glide.to, half.exit);
  assert.equal(half.glide.ms, DRIFT_FULL_MS.Building / 2, 'and at the exit at the three-hour mark');
  const stuck = glideFor(5);
  assert.deepEqual([stuck.glide.from, stuck.glide.to, stuck.glide.ms], [stuck.exit, stuck.exit, 0], 'past three hours: at the exit, still');
  // A minute on, the answer is where the glide had brought the tile: the redraw carries on, no jump back.
  const placedNow = placeArea(building, [consoleTicket({ status: 'Building', stageSince: ago(1) })], CONSOLE_NOW);
  const now = glidesOf(building, placedNow, CONSOLE_NOW)[0];
  const later = glidesOf(building, placeArea(building, [consoleTicket({ status: 'Building', stageSince: ago(1) })], CONSOLE_NOW + 60_000), CONSOLE_NOW + 60_000)[0];
  const moved = now.from + (now.to - now.from) * (60_000 / now.ms);
  assert.ok(Math.abs(later.from - moved) < 0.0002, `a minute on: ${later.from} where the glide put it, ${moved}`);
  assert.equal(later.ms, now.ms - 60_000);
  // An area leaving any way but right or down has none.
  const rework = MAP_AREAS.find((a) => a.status === 'Rework');
  assert.equal(rework.exit, 'up');
  assert.deepEqual(glidesOf(rework, placeArea(rework, [consoleTicket({ status: 'Rework' })], CONSOLE_NOW), CONSOLE_NOW), []);
});

test('gliding tiles never end up on top of each other, and none runs into one stopped at the exit (SP-365)', () => {
  const building = MAP_AREAS.find((a) => a.status === GLIDE_AREA);
  const ago = (h) => new Date(CONSOLE_NOW - h * 3_600_000).toISOString();
  for (const hours of [[0, 0.1], [1.2, 1.8], [5, 2.9, 0.4], [9, 9, 9, 9, 9, 9], [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 0.2, 0.7, 2.2]]) {
    const tickets = hours.map((h, i) => consoleTicket({ id: `AL-${20 + i}`, status: 'Building', stageSince: ago(h) }));
    const placed = placeArea(building, tickets, CONSOLE_NOW);
    const glides = glidesOf(building, placed, CONSOLE_NOW);
    const size = slotShare(building, placed.grid, { col: 0, row: 0 }).size;
    const byRow = new Map();
    placed.tiles.forEach((t, i) => byRow.set(t.row, [...(byRow.get(t.row) ?? []), glides[i]]));
    for (const row of byRow.values()) {
      for (const g of row) assert.ok(g.from <= g.to && g.ms >= 0, 'only ever toward the exit');
      const at = (g, ms) => g.from + (g.to - g.from) * Math.min(1, g.ms ? ms / g.ms : 1);
      for (const ms of [0, 1_800_000, 5_400_000, DRIFT_FULL_MS.Building]) {
        const xs = row.map((g) => at(g, ms)).sort((a, b) => a - b);
        for (let i = 1; i < xs.length; i++) assert.ok(xs[i] - xs[i - 1] >= size - 0.0002, `${hours}: two tiles overlap ${ms / 60_000} min on`);
      }
    }
  }
});

test('the Building area carries "running" only while GET /pipeline says Build is running; an unreadable answer is not running (SP-365)', () => {
  const stages = (running) => ({ stages: [{ name: 'Intake', running: true }, { name: 'Build', running }, { name: 'Review', running: true }] });
  assert.equal(buildRunning(stages(true)), true);
  assert.equal(buildRunning(stages(false)), false, 'another lane running is not Build running');
  assert.equal(buildRunning(null), false, 'a failed read');
  assert.equal(buildRunning({}), false);
  const tickets = [consoleTicket({ status: 'Building', stageSince: '2026-11-12T17:00:00.000Z' })];
  const on = renderConsole({ projects: [ALPHA], tickets }, CONSOLE_NOW, { running: runningAreas(stages(true)) });
  const off = renderConsole({ projects: [ALPHA], tickets }, CONSOLE_NOW);
  assert.match(on, /<section class="map-area running" data-stage="Building"/);
  assert.match(on, /<section class="map-area running" data-stage="In review"/, 'Review is running in this answer too');
  assert.equal((on.match(/map-area running/g) ?? []).length, 2, 'only the two glide areas');
  assert.doesNotMatch(off, /map-area running/);
  assert.match(off, /data-glide="right" data-glide-from="[\d.]+" data-glide-to="[\d.]+" data-glide-ms="\d+"/);
  assert.doesNotMatch(on, /style=/, 'no style attribute: the page sets the glide after drawing');
  // The page follows every /pipeline read, and sets the glide as CSS values, as placeOnMap places tiles.
  const app = pageScript();
  assert.match(app, /document\.dispatchEvent\(new Event\(PIPELINE_READ\)\)/);
  assert.match(app, /document\.addEventListener\(PIPELINE_READ, showLanesRunning\)/);
  assert.match(app, /area\.classList\.toggle\('running', running\.includes\(status\)\)/);
  assert.match(app, /glideFrom: '--glide-from', glideTo: '--glide-to'/);
  // The pulse, the glide, and neither under reduced motion or on a phone's stacked areas.
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /\.map-area\.running\[data-area="Building"\] \{ animation: area-pulse /);
  assert.match(css, /@keyframes area-pulse \{ from \{ background: color-mix\(in srgb, var\(--area\) 10%, var\(--bg-surface\)\); \} to \{ background: color-mix\(in srgb, var\(--area\) 35%, var\(--bg-surface\)\); \} \}/);
  // PULSE_MS is two of the stylesheet's halves, or the pulse jumps at each redraw (SP-801).
  const half = css.match(/\.map-area\.running\[data-area="Building"\] \{ animation: area-pulse ([\d.]+)s /);
  assert.ok(half, 'the area-pulse duration is in the stylesheet');
  assert.equal(Number(app.match(/const PULSE_MS = (\d+);/)?.[1]), Number(half[1]) * 2 * 1000, 'PULSE_MS is twice the area-pulse duration');
  assert.match(css, /\.map-area\.running \.tile\[data-glide-ms\] \{ animation: tile-glide var\(--glide-ms\) linear forwards; \}/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.map-area\.running\[data-area="Building"\], \.map-area\.running \.tile\[data-glide-ms\] \{ animation: none; \}/);
});

// ── Review running: the In review area's tiles glide down (SP-366) ─────────

test('the glide down: an In review tile starts where its time in review puts it and reaches the bottom at six hours; one past six hours does not move (SP-366)', () => {
  const review = MAP_AREAS.find((a) => a.status === 'In review');
  assert.equal(review.exit, 'down');
  const ago = (h) => new Date(CONSOLE_NOW - h * 3_600_000).toISOString();
  const glideFor = (hours) => {
    const placed = placeArea(review, [consoleTicket({ status: 'In review', stageSince: ago(hours) })], CONSOLE_NOW);
    const top = slotShare(review, placed.grid, { col: 0, row: 0 }).y;
    // The bottom: where the tile meets the foot of the area's room (SP-374: In review is one row of full-size tiles tall).
    const bottom = Math.round(((review.h - review.foot - placed.grid.size) / review.h) * 10_000) / 10_000;
    assert.ok(bottom >= slotShare(review, placed.grid, { col: 0, row: placed.grid.rows - 1 }).y, 'never short of the last slot');
    return { glide: glidesOf(review, placed, CONSOLE_NOW)[0], top, bottom };
  };
  const fresh = glideFor(0);
  assert.ok(fresh.bottom > fresh.top, 'In review is tall enough to cross');
  assert.deepEqual(fresh.glide, { ticket: fresh.glide.ticket, from: fresh.top, to: fresh.bottom, ms: DRIFT_FULL_MS['In review'] });
  const half = glideFor(3);
  assert.ok(Math.abs(half.glide.from - (half.top + half.bottom) / 2) < 0.001, 'three hours in: halfway down');
  assert.equal(half.glide.to, half.bottom);
  assert.equal(half.glide.ms, DRIFT_FULL_MS['In review'] / 2, 'and at the bottom at the six-hour mark');
  const stuck = glideFor(8);
  assert.deepEqual([stuck.glide.from, stuck.glide.to, stuck.glide.ms], [stuck.bottom, stuck.bottom, 0], 'past six hours: at the bottom, still');
  // A minute on, the redraw carries on from where the glide had brought it.
  const at = (now) => glidesOf(review, placeArea(review, [consoleTicket({ status: 'In review', stageSince: ago(2) })], now), now)[0];
  const now = at(CONSOLE_NOW);
  const later = at(CONSOLE_NOW + 60_000);
  const moved = now.from + (now.to - now.from) * (60_000 / now.ms);
  assert.ok(Math.abs(later.from - moved) < 0.0002, `a minute on: ${later.from} where the glide put it, ${moved}`);
  assert.equal(later.ms, now.ms - 60_000);
});

test('In review tiles gliding down never end up on top of each other (SP-366)', () => {
  const review = MAP_AREAS.find((a) => a.status === 'In review');
  const ago = (h) => new Date(CONSOLE_NOW - h * 3_600_000).toISOString();
  for (const hours of [[0, 0.1], [2.4, 3.6], [9, 5.8, 0.4], [9, 9, 9, 9, 9, 9], [0, 1, 2, 3, 4, 5, 6, 7, 0.5, 1.5, 4.5, 0.2, 2.2, 3.3]]) {
    const tickets = hours.map((h, i) => consoleTicket({ id: `AL-${40 + i}`, status: 'In review', stageSince: ago(h) }));
    const placed = placeArea(review, tickets, CONSOLE_NOW);
    const glides = glidesOf(review, placed, CONSOLE_NOW);
    // Shares of the area's height: a tile's height is its width's share scaled by the area's shape.
    const tall = slotShare(review, placed.grid, { col: 0, row: 0 }).size * review.w / review.h;
    const byCol = new Map();
    placed.tiles.forEach((t, i) => byCol.set(t.col, [...(byCol.get(t.col) ?? []), glides[i]]));
    for (const col of byCol.values()) {
      for (const g of col) assert.ok(g.from <= g.to && g.ms >= 0, 'only ever down');
      const at = (g, ms) => g.from + (g.to - g.from) * Math.min(1, g.ms ? ms / g.ms : 1);
      for (const ms of [0, 3_600_000, 10_800_000, DRIFT_FULL_MS['In review']]) {
        const ys = col.map((g) => at(g, ms)).sort((a, b) => a - b);
        for (let i = 1; i < ys.length; i++) assert.ok(ys[i] - ys[i - 1] >= tall - 0.0003, `${hours}: two tiles overlap ${ms / 60_000} min on`);
      }
    }
  }
});

test('the In review area carries "running" only while GET /pipeline says Review is running, and glides down without the pulse (SP-366)', () => {
  assert.deepEqual(GLIDE_AREAS, { Building: 'Build', 'In review': 'Review' });
  const stages = (build, review) => ({ stages: [{ name: 'Build', running: build }, { name: 'Review', running: review }] });
  assert.equal(laneRunning(stages(false, true), 'Review'), true);
  assert.deepEqual(runningAreas(stages(false, true)), ['In review']);
  assert.deepEqual(runningAreas(stages(true, true)), ['Building', 'In review']);
  assert.deepEqual(runningAreas(stages(true, false)), ['Building']);
  assert.deepEqual(runningAreas(null), [], 'an unreadable answer: nothing runs');
  const tickets = [
    consoleTicket({ id: 'AL-1', status: 'Building', stageSince: '2026-11-12T17:00:00.000Z' }),
    consoleTicket({ id: 'AL-2', status: 'In review', stageSince: '2026-11-12T16:00:00.000Z' }),
  ];
  const html = (pipeline) => renderConsole({ projects: [ALPHA], tickets }, CONSOLE_NOW, { running: runningAreas(pipeline) });
  const reviewOnly = html(stages(false, true));
  assert.match(reviewOnly, /<section class="map-area running" data-stage="In review"/, 'In review runs, and never pulses');
  assert.match(reviewOnly, /<section class="map-area" data-stage="Building"/, 'Building still while Build sleeps');
  assert.match(reviewOnly, /data-glide="down" data-glide-from="[\d.]+" data-glide-to="[\d.]+" data-glide-ms="\d+" href="\/t\/AL-2"/);
  const both = html(stages(true, true));
  assert.match(both, /<section class="map-area running" data-stage="Building"/);
  assert.match(both, /<section class="map-area running" data-stage="In review"/);
  const neither = html(null);
  assert.doesNotMatch(neither, /map-area running/);
  // Only Building pulses: no pulse rule names In review.
  assert.doesNotMatch(readFileSync(WEB('app.css'), 'utf8'), /data-area="In review"\][^{]*\{ animation/);
  assert.doesNotMatch(both, /style=/, 'no style attribute');
  // In review's tiles glide on top, under the same reduced-motion and phone rules as Building's.
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /\.map-area\.running \.tile\[data-glide="down"\] \{ animation-name: tile-glide-down; \}/);
  assert.match(css, /@keyframes tile-glide-down \{ from \{ top: calc\(var\(--glide-from\) \* 100%\); \} to \{ top: calc\(var\(--glide-to\) \* 100%\); \} \}/);
  assert.ok(css.indexOf('tile-glide-down;') < css.indexOf('@media (prefers-reduced-motion: reduce)'), 'reduced motion comes later, so it wins');
  // The page toggles every glide area on each /pipeline read.
  const app = pageScript();
  assert.match(app, /for \(const status of Object\.keys\(GLIDE_AREAS\)\)/);
});

// ── Tiles slide when their status changes (SP-335) ───────────────────────────

test('tileMoves: a tile in both draws that changed place moved, by how far; one that stayed is still', () => {
  const before = [{ id: 'a', x: 10, y: 20 }, { id: 'b', x: 50, y: 50 }];
  const after = [{ id: 'a', x: 210, y: 5 }, { id: 'b', x: 50, y: 50 }];
  assert.deepEqual(tileMoves(before, after), { moved: [{ id: 'a', dx: 200, dy: -15 }], still: ['b'], added: [], gone: [] });
});

test('tileMoves: a ticket new to the board is added; one gone from it is gone, with its old place', () => {
  const before = [{ id: 'a', x: 1, y: 2 }, { id: 'old', x: 30, y: 40 }];
  const after = [{ id: 'a', x: 1, y: 2 }, { id: 'new', x: 70, y: 80 }];
  assert.deepEqual(tileMoves(before, after), { moved: [], still: ['a'], added: ['new'], gone: [{ id: 'old', x: 30, y: 40 }] });
});

test('tileMoves: a shift inside its area (the queue moved up) slides too; a wobble under MOVE_MIN does not', () => {
  const before = [{ id: 'a', x: 0, y: 40 }, { id: 'b', x: 0, y: 80 }];
  const after = [{ id: 'a', x: 0, y: 40 + MOVE_MIN / 2 }, { id: 'b', x: 0, y: 40 + 40 / 2 }];
  assert.deepEqual(tileMoves(before, after).moved, [{ id: 'b', dx: 0, dy: -20 }]);
  assert.deepEqual(tileMoves(before, after).still, ['a']);
});

test('tileMoves: an empty board before fades every tile in; an empty board after fades every tile out', () => {
  const tiles = [{ id: 'a', x: 1, y: 2 }, { id: 'b', x: 3, y: 4 }];
  assert.deepEqual(tileMoves([], tiles), { moved: [], still: [], added: ['a', 'b'], gone: [] });
  assert.deepEqual(tileMoves(tiles, []), { moved: [], still: [], added: [], gone: tiles });
  assert.deepEqual(tileMoves([], []), { moved: [], still: [], added: [], gone: [] });
});

test('tileMoves: the first draw (no map before) moves and fades nothing', () => {
  const tiles = [{ id: 'a', x: 1, y: 2 }];
  assert.deepEqual(tileMoves(null, tiles), { moved: [], still: ['a'], added: [], gone: [] });
  assert.deepEqual(tileMoves(undefined, []), { moved: [], still: [], added: [], gone: [] });
});

test('tileMoves: an id listed twice counts once, at its first place', () => {
  const before = [{ id: 'a', x: 0, y: 0 }];
  const after = [{ id: 'a', x: 0, y: 0 }, { id: 'a', x: 99, y: 99 }];
  assert.deepEqual(tileMoves(before, after), { moved: [], still: ['a'], added: [], gone: [] });
});

test('the Console reads every tile\'s place before it redraws and slides them after, never on a first draw or with reduced motion', () => {
  const app = pageScript();
  const draw = /async function drawConsole\((?:\{[^}]*\} = \{\})?\) \{([\s\S]*?)\n\}/.exec(app)[1];
  assert.ok(draw.includes('const before = mapTiles()'));
  assert.ok(draw.indexOf('const before = mapTiles()') < draw.indexOf('main.innerHTML'), 'the places are read before the map is replaced');
  assert.ok(draw.indexOf('slideTiles(before)') > draw.indexOf('placeOnMap()'), 'the slide runs once the new tiles are placed');
  const slide = /function slideTiles\(before\) \{([\s\S]*?)\n\}/.exec(app)[1];
  assert.match(slide, /if \(!before \|\| !after \|\| stillPlease\(\)\) return;/);
  assert.match(app, /matchMedia\?\.\('\(prefers-reduced-motion: reduce\)'\)/);
});

test('the slide, fade in and fade out are short, and reduced motion turns each of them off', () => {
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /\.console-map \.tile\.tile-moving \{[^}]*transition: transform 450ms/);
  assert.match(css, /\.console-map \.tile\.tile-arriving \{[^}]*animation: tile-arrive 450ms/);
  assert.match(css, /\.console-map > \.tile\.tile-leaving \{[^}]*animation: tile-leave 450ms/);
  assert.match(pageScript(), /const SLIDE_MS = 450;/);
  const reduced = css.slice(css.indexOf('/* SP-335'), css.indexOf('/* SP-334'));
  const media = reduced.slice(reduced.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.match(media, /\.tile-moving \{ transition: none; \}/);
  assert.match(media, /\.tile-arriving[^{]*\{ animation: none; \}/);
  assert.match(media, /\.tile-leaving \{ display: none; \}/);
});

// ── The layout the operator drew (SP-374) ────────────────────────────────────

test('the Console has no "Task Submitted" funnel and starts with the instructions, then the map (SP-652, SP-788)', () => {
  const html = renderConsole(null, CONSOLE_NOW);
  assert.doesNotMatch(html, /map-funnel|Task Submitted/);
  assert.match(html, /^<div class="console"><p class="map-detours-key quiet">[^<]+<\/p><div class="console-map"/);
  assert.doesNotMatch(readFileSync(WEB('app.css'), 'utf8'), /map-funnel/);
});

test('no tile is drawn taller than its area\'s room, so Live\'s short strip keeps its tiles inside it (SP-374)', () => {
  for (const area of MAP_AREAS) {
    for (const n of [1, 3, 12, 60]) {
      const placed = placeArea(area, Array.from({ length: n }, (_, i) => consoleTicket({ id: `AL-${i + 1}`, status: area.status })), CONSOLE_NOW);
      for (const slot of [...placed.tiles, ...(placed.more ? [placed.more] : [])]) {
        const { x, y, size } = slotShare(area, placed.grid, slot);
        const tall = (size * area.w) / area.h;
        assert.ok(y + tall <= 1 + 1e-9, `${area.status} with ${n}: a tile hangs out of the bottom`);
        assert.ok(x + size <= 1 + 1e-9, `${area.status} with ${n}: a tile hangs out of the side`);
      }
    }
  }
  const live = MAP_AREAS.find((a) => a.status === 'Live');
  assert.ok(placeArea(live, [consoleTicket({ status: 'Live' })], CONSOLE_NOW).grid.size < TILE_MAX, 'Live\'s tiles are smaller than the largest');
});

test('each green arrow is the same length, with the border it crosses through the middle of its shaft, its head not counted (SP-660)', () => {
  const at = Object.fromEntries(MAP_AREAS.map((a) => [a.status, a]));
  const green = MAP_DETOURS.filter((d) => d.kind === 'forward');
  assert.equal(green.length, 9);
  const lengths = new Set();
  for (const d of green) {
    assert.equal(d.path.length, 2, `${d.from} -> ${d.to} is straight`);
    const [[x0, y0], [x1, y1]] = d.path;
    const a = at[d.from];
    const b = at[d.to];
    const across = y0 === y1;
    assert.ok(across || x0 === x1, `${d.from} -> ${d.to} runs square to its border`);
    const [tail, tip] = across ? [x0, x1] : [y0, y1];
    const [low, high, size] = across ? [a.x, b.x, 'w'] : [a.y, b.y, 'h'];
    const border = low < high ? a[across ? 'x' : 'y'] + a[size] : b[across ? 'x' : 'y'] + b[size];
    // The shaft runs from the tail to the head's base (where the drawn line ends), as the page draws it.
    const base = across ? Number(/^M\S+ \S+ L(\S+) /.exec(detourPathData(d.path).line)[1]) : Number(/^M\S+ \S+ L\S+ (\S+)$/.exec(detourPathData(d.path).line)[1]);
    assert.ok(Math.abs(Math.abs(border - tail) - Math.abs(base - border)) < 0.015, `${d.from} -> ${d.to}'s shaft is half each side of ${border}`);
    assert.ok((tail - border) * (tip - border) < 0, `${d.from} -> ${d.to} crosses ${border}`);
    lengths.add(Math.round(Math.abs(tip - tail) * 100) / 100);
  }
  assert.equal(lengths.size, 1, `all one length: ${[...lengths]}`);
});

/** The corners of an arrow's head, read back from the path the page draws. */
const headCorners = (path) => [...detourPathData(path).head.matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
/** A head's bounding box. */
const headBox = (path) => {
  const corners = headCorners(path);
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
};
/** Whether the segment p to q touches the box, by clipping it to the box's four sides. */
const crosses = ([px, py], [qx, qy], box) => {
  let from = 0;
  let to = 1;
  for (const [p, q] of [[px - qx, px - box.left], [qx - px, box.right - px], [py - qy, py - box.top], [qy - py, box.bottom - py]]) {
    if (p === 0) { if (q < 0) return false; } else if (p < 0) from = Math.max(from, q / p); else to = Math.min(to, q / p);
  }
  return from <= to;
};

test('every green arrowhead stands at least 1 unit from every section border and from every red line as drawn (SP-660)', () => {
  const css = readFileSync(WEB('app.css'), 'utf8');
  const half = Number(/\.map-detours \.detour-line \{[^}]*stroke-width: ([\d.]+);/.exec(css)[1]) / 2;
  const red = MAP_DETOURS.filter((d) => d.kind === 'back');
  for (const d of MAP_DETOURS.filter((x) => x.kind === 'forward')) {
    const box = headBox(d.path);
    const grown = (by) => ({ left: box.left - by, right: box.right + by, top: box.top - by, bottom: box.bottom + by });
    for (const a of MAP_AREAS) {
      const c = [[a.x, a.y], [a.x + a.w, a.y], [a.x + a.w, a.y + a.h], [a.x, a.y + a.h]];
      c.forEach((p, i) => assert.ok(!crosses(p, c[(i + 1) % 4], grown(0.999)), `${d.from} -> ${d.to}'s head is by ${a.status}'s border`));
    }
    // A red line's drawn edge is half its width out; its head is wider still.
    for (const r of red) {
      r.path.slice(1).forEach((q, i) => assert.ok(!crosses(r.path[i], q, grown(0.999 + half)), `${d.from} -> ${d.to}'s head is by the red ${r.from} -> ${r.to}`));
      const other = headBox(r.path);
      const near = grown(0.999);
      assert.ok(other.right < near.left || other.left > near.right || other.bottom < near.top || other.top > near.bottom, `${d.from} -> ${d.to}'s head is by the head of the red ${r.from} -> ${r.to}`);
    }
  }
});

test('the Rework → Building arrow lines up with the center of Building\'s first column of tasks, for one to four tasks (SP-805)', () => {
  const building = MAP_AREAS.find((a) => a.status === 'Building');
  const arrow = MAP_DETOURS.find((d) => d.from === 'Rework' && d.to === 'Building');
  const [[x0], [x1]] = arrow.path;
  assert.equal(x0, x1, 'the arrow is straight up');
  for (const n of [1, 2, 3, 4]) {
    const grid = areaGrid(building, n);
    const slot = slotShare(building, grid, { col: 0, row: 0 });
    const centre = building.x + (slot.x + slot.size / 2) * building.w;
    assert.ok(Math.abs(centre - x0) < 0.1, `with ${n} in Building the first column's center is ${centre}, the arrow stands at ${x0}`);
  }
});

test('no green arrow, head or shaft, falls in the band where an area\'s centered name is drawn (SP-741)', () => {
  // The name sits in the middle of its area, in the area's head strip. At the narrowest map (a 1000px window) a letter is about 1.4 units wide.
  const UNITS_PER_LETTER = 1.4;
  for (const d of MAP_DETOURS.filter((x) => x.kind === 'forward')) {
    const [[x0, y0], [x1, y1]] = d.path;
    const arrow = { left: Math.min(x0, x1, headBox(d.path).left), right: Math.max(x0, x1, headBox(d.path).right), top: Math.min(y0, y1), bottom: Math.max(y0, y1, headBox(d.path).bottom) };
    for (const a of MAP_AREAS) {
      const half = (a.status.length * UNITS_PER_LETTER) / 2;
      const centre = a.x + a.w / 2;
      const name = { left: centre - half, right: centre + half, top: a.y, bottom: a.y + a.head };
      const apart = arrow.right <= name.left || arrow.left >= name.right || arrow.bottom <= name.top || arrow.top >= name.bottom;
      assert.ok(apart, `${d.from} -> ${d.to} runs through ${a.status}'s centered name`);
    }
  }
});

test('no tile ever hides a green arrow or a route\'s point, however full an area is, and no green arrow runs under a tile (SP-374, SP-660)', () => {
  const clear = (box, tile) => box.right <= tile.left || box.left >= tile.right || box.bottom <= tile.top || box.top >= tile.bottom;
  for (const area of MAP_AREAS) {
    for (const n of [1, 2, 3, 4, 6, 9, 12, 30, 200]) {
      const placed = placeArea(area, Array.from({ length: n }, (_, i) => consoleTicket({ id: `AL-${i + 1}`, status: area.status })), CONSOLE_NOW);
      // Every slot of the grid, not only the filled ones: drift and the glide move tiles between them.
      for (let col = 0; col < placed.grid.cols; col++) {
        for (let row = 0; row < placed.grid.rows; row++) {
          const { x, y, size } = slotShare(area, placed.grid, { col, row });
          const left = area.x + x * area.w;
          const top = area.y + y * area.h;
          const tile = { left, top, right: left + size * area.w - 0.01, bottom: top + size * area.w - 0.01 };
          for (const d of MAP_DETOURS) {
            const [tx, ty] = d.path[d.path.length - 1];
            assert.ok(clear({ left: tx, right: tx, top: ty, bottom: ty }, tile), `${area.status} with ${n}: a tile covers where ${d.from} -> ${d.to} points`);
            if (d.kind !== 'forward') continue;
            assert.ok(clear(headBox(d.path), tile), `${area.status} with ${n}: a tile covers the head of ${d.from} -> ${d.to}`);
            const [[x0, y0], [x1, y1]] = d.path;
            const whole = { left: Math.min(x0, x1), right: Math.max(x0, x1), top: Math.min(y0, y1), bottom: Math.max(y0, y1) };
            assert.ok(clear(whole, tile), `${area.status} with ${n}: a tile covers ${d.from} -> ${d.to}`);
          }
        }
      }
    }
  }
});

test('with All Projects remembered, the Console\'s List and Lanes tabs open /list and /lanes, so a click on one keeps All Projects (SP-429)', () => {
  const app = pageScript();
  const draw = /async function drawConsole\((?:\{[^}]*\} = \{\})?\) \{([\s\S]*?)\n\}/.exec(app)[1];
  // The lines that choose the tabs' project, run against each thing that can be remembered.
  const pick = /(const project = savedProject\(\);[\s\S]*?const slug = [^\n]*\n)/.exec(draw)[1];
  const sw = /function viewSwitch\(slug, current\) \{[\s\S]*?\n\}/.exec(app)[0];
  const tabs = (remembered, projects) => new Function('savedProject', 'ALL_PROJECTS', 'answer', `${sw}\n${pick}\nreturn all || slug ? viewSwitch(slug, 'console') : '';`)(() => remembered, '*', { projects });
  const projects = [{ slug: 'alpha' }, { slug: 'beta' }];
  const all = tabs('*', projects);
  assert.match(all, /<a href="\/list">List<\/a><a href="\/lanes">Lanes<\/a>/, 'All Projects remembered: no project after /list and /lanes');
  assert.doesNotMatch(all, /\/list\/alpha|\/lanes\/alpha/, 'never the first project in its place');
  assert.match(tabs('beta', projects), /<a href="\/list\/beta">List<\/a><a href="\/lanes\/beta">Lanes<\/a>/, 'a remembered project keeps its own tabs');
  assert.match(tabs(null, projects), /href="\/list\/alpha"/, 'nothing remembered: the first project, as before');
  assert.match(tabs('gone', projects), /href="\/list\/alpha"/, 'a project no longer listed: the first');
  assert.equal(tabs('*', []), '', 'no projects at all: no tabs');
});

// ── The Add Task bar on the Console (SP-669) ────────────────────────────────

test('SP-669: the Console draws the one shared Add Task box above the filter bar, wired, and its filing draws the Console again', () => {
  const app = pageScript();
  const draw = /async function drawConsole\((?:\{[^}]*\} = \{\})?\) \{([\s\S]*?)\n\}/.exec(app)[1];
  // One box, drawn by the shared function: List and Lanes call it too, and the markup lives nowhere else.
  assert.match(draw, /projects: answer\.projects,\s*project: pickedProject \|\| null,\s*projectName: [^\n]*,\n/);
  assert.equal((app.match(/<section class="add-task"/g) || []).length, 1, 'the box markup is in one place');
  assert.match(tasksHeaderSource(app), /\$\{renderAddTask\(\{ projects, project, projectName \}\)\}/, 'List, Lanes and the Console draw it from the same function');
  // SP-722: the box, the filing note, the filter bar, then the map.
  const header = tasksHeaderSource(app);
  assert.ok(header.indexOf('renderAddTask(') < header.indexOf('${filedNote(') && header.indexOf('${filedNote(') < header.indexOf('${filters}'), 'above the filter bar');
  assert.ok(draw.indexOf('tasksHeader({') < draw.indexOf('renderConsole(shown'), 'above the map');
  assert.match(draw, /wireAddTask\(pickedProject \|\| null, 'console', adding, inProject\.tickets\.map\([^\n]+\);\s*wireSuggestSide\(pickedProject \|\| null, 'console'\);/);
  // Filed, or after a Suggest run files, the page draws the Console again with the filed pod.
  assert.match(draw, /\n    filed,\n    uploaded,\n/);
  const add = readFileSync(WEB('page-add-task.mjs'), 'utf8');
  assert.match(add, /function drawView\(slug, view, opts\) \{\s*if \(typeof view === 'function'\) return view\(opts\);\s*if \(view === 'waiting'\) return drawWaiting\(opts\);\s*return view === 'console' \? drawConsole\(opts\) : drawProject\(slug, view, opts\);/);
  assert.equal((add.match(/drawProject\(/g) || []).length, 1, 'every redraw goes through drawView');
});

const shownWords = (text) => text.replace(/\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, name, words) => words ?? name);
const markersOf = (text) => [...text.matchAll(/\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g)].map((m) => m[1]);
const STAGE_NAMES = MAP_AREAS.map((a) => a.status);
const isHelpName = (n) => helpOf(n) !== null;

test('every route has a help text of at most 80 words, and every [[mention]] in it names a real help (SP-685, SP-800)', () => {
  const names = new Set(MAP_DETOURS.map(routeName));
  assert.equal(names.size, MAP_DETOURS.length, 'route names are unique');
  for (const d of MAP_DETOURS) {
    assert.equal(typeof d.help, 'string');
    assert.ok(d.help.trim().length > 0, `${routeName(d)} has help`);
    assert.ok(shownWords(d.help).split(/\s+/).length <= 80, `${routeName(d)} help is at most 80 words`);
    for (const name of markersOf(d.help)) {
      assert.ok(isHelpName(name), `${routeName(d)} mentions "${name}", which has no help`);
      assert.notEqual(name, routeName(d), `${routeName(d)} does not link to itself`);
    }
    assert.doesNotMatch(d.help.replace(/\[\[[^\]]*\]\]/g, ''), /\[\[|\]\]/, `${routeName(d)} has a stray marker`);
    // Every mention of another stage, and of a loop, is a link (SP-800).
    const bare = d.help.replace(/\[\[[^\]]*\]\]/g, '');
    for (const stage of STAGE_NAMES) assert.doesNotMatch(bare, new RegExp(`\\b${stage}\\b`), `${routeName(d)} names ${stage} without a link`);
    assert.doesNotMatch(bare, /\b(build|review|intake) loop\b|\brelay\b/, `${routeName(d)} names a loop without a link`);
  }
});

test('all eight stages have a help text of at most 120 words whose links are real, never to itself (SP-800)', () => {
  assert.deepEqual(Object.keys(STAGE_HELP).sort(), [...STAGE_NAMES].sort());
  for (const stage of STAGE_NAMES) {
    const text = STAGE_HELP[stage];
    assert.ok(shownWords(text).split(/\s+/).length <= 120, `${stage} help is at most 120 words`);
    for (const name of markersOf(text)) {
      assert.ok(isHelpName(name), `${stage} links "${name}", which has no help`);
      assert.notEqual(name, stage, `${stage} does not link to itself`);
    }
    assert.doesNotMatch(text.replace(/\[\[[^\]]*\]\]/g, ''), /\[\[|\]\]/, `${stage} has a stray marker`);
  }
});

test('each stage text links every arrow into and out of it, and names no other stage or loop unlinked (SP-800)', () => {
  for (const stage of STAGE_NAMES) {
    const linked = new Set(markersOf(STAGE_HELP[stage]));
    for (const d of MAP_DETOURS.filter((x) => x.from === stage || x.to === stage)) assert.ok(linked.has(routeName(d)), `${stage} links ${routeName(d)}`);
    const bare = STAGE_HELP[stage].replace(/\[\[[^\]]*\]\]/g, '');
    for (const other of STAGE_NAMES.filter((n) => n !== stage)) assert.doesNotMatch(bare, new RegExp(`\\b${other}\\b`), `${stage} names ${other} without a link`);
    assert.doesNotMatch(bare, /\b(build|review|intake) loop\b|\brelay\b/, `${stage} names a loop without a link`);
  }
});

test('the Building help links In review, the Building → In review arrow and the build loop (SP-800)', () => {
  const linked = markersOf(STAGE_HELP.Building);
  for (const want of ['In review', 'Building → In review', 'loop:build']) assert.ok(linked.includes(want), `Building links ${want}`);
});

test('a loop help is the Docs page text itself, not a copy (SP-800)', () => {
  for (const loop of LOOP_QUEUE_STAGES) {
    const help = helpOf(`loop:${loop.id}`);
    assert.ok(help.html.includes(escapeHtml(loop.copy)), `${loop.id} shows the Docs text`);
  }
  assert.equal(helpOf('loop:nobody'), null);
  assert.equal(helpOf('Nowhere'), null);
  assert.equal(helpOf('Building').title, 'Building');
  assert.equal(helpOf('loop:build').title, 'Build Loop');
  const src = readFileSync(WEB('render-console.mjs'), 'utf8');
  assert.doesNotMatch(src, /The build lane runs the loop-build skill/, 'the loop text is not copied into the Console');
});

test('a stage and a loop marker become buttons naming that help, and the text stays escaped (SP-800)', () => {
  const html = helpOf('Queued').html;
  assert.match(html, /<button type="button" class="link route-link" data-help="Rework">Rework<\/button>/);
  assert.match(html, /<button type="button" class="link route-link" data-help="loop:build">build loop<\/button>/);
  assert.match(html, /data-route="Queued → Building">Queued → Building<\/button>/);
  assert.doesNotMatch(html, /\[\[|\]\]/);
  assert.equal(routeHelpHtml({ help: '<b> [[loop:nobody|a loop]] [[Live]]' }), '&lt;b&gt; a loop <button type="button" class="link route-link" data-help="Live">Live</button>');
});

test('a stage name is a button, and the page opens the stage help from the background, not from a tile (SP-800)', () => {
  const html = renderConsole({ projects: [ALPHA], tickets: [consoleTicket({ status: 'Building' })] }, CONSOLE_NOW);
  assert.equal([...html.matchAll(/<button type="button" class="stage-name" aria-haspopup="dialog">/g)].length, MAP_AREAS.length);
  assert.match(DETOURS_KEY, /empty part of a stage/);
  const page = readFileSync(WEB('page-console.mjs'), 'utf8');
  assert.match(page, /area\.addEventListener\('click'/);
  assert.match(page, /e\.target\.closest\('a, summary, details, button, input, select, textarea, \.tile, \.link-icon'\)/);
  assert.match(page, /if \(own && own !== name\) return;/);
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /\.map-area \{ cursor: pointer; \}/);
  assert.match(css, /\.map-area h2 \.stage-name:focus-visible \{ outline: 2px solid var\(--focus-ring-color\)/);
  assert.doesNotMatch(page, /style="/);
});

test('route help turns each mention into a button naming that route, and escapes the rest (SP-685)', () => {
  const html = routeHelpHtml(MAP_DETOURS.find((d) => d.from === 'Queued' && d.to === 'Building'));
  assert.match(html, /<button type="button" class="link route-link" data-route="Rework → Building">Rework → Building<\/button>/);
  assert.match(html, /data-route="Building → In review"/);
  assert.doesNotMatch(html, /\[\[|\]\]/);
  assert.equal(routeHelpHtml({ help: 'a <b> [[Nowhere]]' }), 'a &lt;b&gt; Nowhere');
});

test('each arrow can be reached by keyboard, and the Console page wires the help dialog (SP-685)', () => {
  const svg = renderDetours();
  assert.equal([...svg.matchAll(/ tabindex="0" role="button" aria-label="/g)].length, MAP_DETOURS.length);
  assert.match(DETOURS_KEY, /Click an arrow/);
  assert.doesNotMatch(DETOURS_KEY, /Hover/);
  const page = readFileSync(WEB('page-console.mjs'), 'utf8');
  assert.match(page, /<dialog class="route-help" aria-labelledby="route-help-title">\s*<form method="dialog">\s*<button type="submit" class="close" aria-label="Close">×<\/button>/);
  assert.match(page, /<h2 id="route-help-title" tabindex="-1">Route Help<\/h2>/);
  assert.match(page, /e\.key !== 'Enter' && e\.key !== ' '/);
  assert.match(page, /wireRouteHelp\(\);/);
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /\.map-detours \.detour:focus-visible \.detour-line \{[^}]*stroke: var\(--focus-ring-color\)/);
  assert.doesNotMatch(css, /\.map-detours \.detour:focus-visible \{[^}]*outline: 2px/);
  assert.match(page, /show\(b\.dataset\.route \?\? b\.dataset\.help\); title\.focus\(\)/);
  assert.match(page, /<h2 id="route-help-title" tabindex="-1">/);
  assert.match(css, /dialog\.route-help \{[^}]*min-width: min\(\d+px, 100%\);/);
});

// ── The tile popup (SP-686) ──────────────────────────────────────────────────

test('a tile carries no browser tooltip of its own; its popup text rides hidden inside it', () => {
  const html = renderConsoleTile(consoleTicket({ summary: 'Short words.' }), ALPHA, CONSOLE_NOW);
  assert.doesNotMatch(html.split('>')[0], /title=/);
  assert.match(html, /<span class="tile-popup-text" hidden>.*Short words\./);
});

test('no part of a tile has a browser tooltip, so only the popup shows (SP-686)', () => {
  const html = renderConsoleTile(consoleTicket({ summary: 'Short words.', hold: { reasons: ['waits on al-3 (still open)'] } }), ALPHA, CONSOLE_NOW);
  // The stage word's own title ("Building, round 2", SP-779; the Ready and Needs Input words had one before) is the one allowed.
  assert.doesNotMatch(html.replace(/<span class="tile-popup-text" hidden>.*?<\/span><\/span>/, '').replace(/(<span class="fact stage[^>]*?) title="[^"]*"/, '$1'), /title=/);
});

test('each popup detail line sits on its own line (SP-686)', () => {
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /\.tile-popup \.pop-line \{ display: block; \}/);
});

test('the popup holds id, title, summary and each detail that has a value, and leaves out the rest', () => {
  const full = renderTilePopup(consoleTicket({ summary: 'About it.', type: 'feature', tags: ['console'], assignee: 'build lane', pullRequest: 'https://github.com/o/r/pull/42', waitingOnOperator: true }), CONSOLE_NOW);
  for (const part of ['AL-7: Fix the thing', 'About it.', 'Queued for 3h', 'in 12 min', 'Waiting on you', 'Feature', 'console', 'build lane', '#42']) assert.ok(full.includes(part), part);
  const bare = renderTilePopup(consoleTicket({ status: 'Live' }), CONSOLE_NOW);
  assert.doesNotMatch(bare, /Next Change|Assigned To|Pull Request|pop-summary|Waiting on you|\(none\)/);
});

test('every piece of ticket text in the popup is escaped', () => {
  const html = renderTilePopup(consoleTicket({ name: '<b>x</b>', summary: '<i>y</i>', assignee: '<u>z</u>' }), CONSOLE_NOW);
  assert.doesNotMatch(html, /<b>|<i>|<u>/);
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
});

test('the popup leaves out a next change and a stage age it cannot read, never drawing a dash', () => {
  const html = renderTilePopup(consoleTicket({ nextChange: null, stageSince: 'not a time' }), CONSOLE_NOW);
  assert.doesNotMatch(html, new RegExp(CONSOLE_UNKNOWN));
  assert.doesNotMatch(html, /Next Change/);
  assert.match(html, /<span class="pop-key">Stage<\/span> Queued<\/span>/);
});

test('the popup opens above its tile, left edges in line; below when there is no room above; whole at the right edge (SP-734)', () => {
  const screen = { top: 56, width: 1280, height: 900 };
  const size = { width: 320, height: 140 };
  const tile = (left, top) => ({ left, top, bottom: top + 40 });
  assert.deepEqual(placePopup(tile(300, 400), size, screen), { top: 252, left: 300 }, 'its bottom edge, 392, is 8px above the tile');
  assert.deepEqual(placePopup(tile(300, 204), size, screen), { top: 56, left: 300 }, 'just enough room under the page header');
  assert.deepEqual(placePopup(tile(300, 203), size, screen), { top: 251, left: 300 }, 'a pixel short: 8px below the tile');
  assert.deepEqual(placePopup(tile(1200, 400), size, screen), { top: 252, left: 952 }, 'slid left, 8px from the right edge');
  assert.deepEqual(placePopup(tile(100, 60), size, { top: 56, width: 300, height: 200 }), { top: 60, left: 8 }, 'room on neither side: whole all the same');
  assert.deepEqual(placePopup(tile(300, -30), size, screen), { top: 56, left: 300 }, 'a tile scrolled under the header: the popup never goes behind it');
  // The page places its one shared popup by it, whether the mouse or the keyboard opened it.
  const show = /function showPopup\(anchor\) \{([\s\S]*?)\n\}/.exec(pageScript())[1];
  assert.match(show, /const \{ top, left \} = placePopup\(a, popup\.getBoundingClientRect\(\), screen\);/);
  assert.match(show, /top: Math\.max\(0, document\.querySelector\('body > header'\)\.getBoundingClientRect\(\)\.bottom\)/, 'the header bottom, never negative once it scrolls away on a phone (SP-836)');
});

test('a tile darkens one step for each time its ticket went into Rework, 3 or more the same, and says so in words (SP-740)', () => {
  const classOf = (n) => /^<a class="([^"]*)"/.exec(renderConsoleTile(consoleTicket({ sentBack: n }), ALPHA, CONSOLE_NOW))[1];
  assert.equal(classOf(0), 'tile');
  assert.match(classOf(1), /\bsent sent-1\b/);
  assert.match(classOf(2), /\bsent sent-2\b/);
  assert.match(classOf(3), /\bsent sent-3\b/);
  assert.match(classOf(7), /\bsent-3\b/);
  assert.equal(sentBackText({ sentBack: 0 }), '');
  assert.equal(sentBackText({ sentBack: 1 }), 'Sent back 1 time');
  assert.equal(consoleSentBack({}), 0);
  const zero = renderConsoleTile(consoleTicket({ sentBack: 0 }), ALPHA, CONSOLE_NOW);
  const two = renderConsoleTile(consoleTicket({ sentBack: 2 }), ALPHA, CONSOLE_NOW);
  assert.ok(!/ent back/.test(zero));
  assert.match(two, /aria-label="[^"]*; sent back 2 times\./);
  assert.match(two, /<span class="pop-line">Sent back 2 times<\/span>/);
  assert.ok(!/ style=/.test(two));
});

test('a Live tile never takes the Rework grey, so its feature colour shows, yet still says it was sent back (SP-772)', () => {
  const draw = (over) => renderConsoleTile(consoleTicket({ status: 'Live', ...over }), ALPHA, CONSOLE_NOW);
  const classOf = (html) => /^<a class="([^"]*)"/.exec(html)[1];
  for (const n of [1, 2, 3, 7]) assert.ok(!/\bsent\b|sent-\d/.test(classOf(draw({ sentBack: n }))), `Live sent back ${n} times has no grey`);
  assert.match(classOf(draw({ sentBack: 2, tags: ['feature:Login'] })), /\bfeature feature-\d+\b/);
  assert.ok(!/sent-/.test(classOf(draw({ sentBack: 2, tags: ['feature:Login'] }))));
  const live = draw({ sentBack: 2 });
  assert.match(live, /aria-label="[^"]*; sent back 2 times\./);
  assert.match(live, /<span class="pop-line">Sent back 2 times<\/span>/);
  assert.match(classOf(renderConsoleTile(consoleTicket({ status: 'Ready to launch', sentBack: 2 }), ALPHA, CONSOLE_NOW)), /\bsent sent-2\b/);
});

test('each Rework step is a true grey that wins over the feature colour, darker than the last, and the text reads on it (SP-740, SP-766)', () => {
  const css = drawnCss();
  const ink = /--ink-primary: (#[0-9a-f]{6})/.exec(css)[1];
  const lum = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  for (let n = 1; n < SENT_BACK_SHADES.length; n++) {
    const grey = SENT_BACK_SHADES[n];
    assert.match(grey, /^#[0-9a-f]{6}$/);
    const [r, g, b] = lum(grey);
    assert.ok(r === g && g === b, `${grey} has equal red, green and blue`);
        assert.ok(css.includes(`.tile.sent-${n} { --tile-glow: ${grey}; background: ${grey}; }`), `rule for step ${n}`);
    if (n > 1) assert.ok(r < lum(SENT_BACK_SHADES[n - 1])[0], `step ${n} is darker than step ${n - 1}`);
    assert.ok(contrast(ink, grey) >= 4.5, `${ink} on ${grey}`);
  }
  const rules = css.split('\n').filter((l) => /^\.tile\.sent-\d /.test(l));
  assert.equal(rules.length, SENT_BACK_SHADES.length - 1);
  for (const rule of rules) assert.ok(!rule.includes('--feature'), 'a sent-back rule never uses the feature colour');
  assert.ok(css.indexOf('.tile.feature {') < css.indexOf('.tile.sent-1 {'), 'the grey rules come after the feature rule');
  assert.ok(!css.includes('--tile-shade-ink'));
  assert.match(css, /\.tile\.sent \.tile-facts:not\(\[data-fill\]\) \{ background: #ffffff; \}/);
  assert.match(css, /text-shadow: 0 0 6px var\(--tile-glow, #ffffff\)/);
});

test('a ribbon fills 4% a minute with its stage colour, up to 60%, and black words read on every stage colour at that ceiling (SP-776)', () => {
  const at = (minutes) => ({ stageSince: new Date(CONSOLE_NOW - minutes * 60_000).toISOString() });
  assert.equal(RIBBON_FILL_PER_MINUTE, 0.04);
  assert.equal(RIBBON_FILL_CEILING, 0.6);
  assert.equal(ribbonFill(at(0), CONSOLE_NOW), 0);
  assert.equal(ribbonFill(at(1), CONSOLE_NOW), 0.04);
  assert.equal(ribbonFill(at(8), CONSOLE_NOW), 0.32);
  assert.equal(ribbonFill(at(15), CONSOLE_NOW), 0.6);
  assert.equal(ribbonFill(at(600), CONSOLE_NOW), 0.6);
  assert.equal(ribbonFill(at(1.9), CONSOLE_NOW), 0.04, 'whole minutes only');
  assert.equal(ribbonFill({}, CONSOLE_NOW), 0);
  assert.equal(ribbonFill({ stageSince: 'not a date' }, CONSOLE_NOW), 0);
  assert.equal(ribbonFill(at(-5), CONSOLE_NOW), 0, 'a time in the future');
  // The tile carries the value; a Live tile carries none.
  assert.match(renderConsoleTile(consoleTicket({ status: 'Building', ...at(8) }), ALPHA, CONSOLE_NOW), /<span class="tile-facts" data-fill="0\.32">/);
  assert.doesNotMatch(renderConsoleTile(consoleTicket({ status: 'Live', ...at(8) }), ALPHA, CONSOLE_NOW), /data-fill/);
  // The fill is a layer behind the words: no colour is typed into the CSS, the words are black.
  const css = drawnCss();
  assert.match(css, /\.tile-facts\.filled::before \{[^}]*background: var\(--ribbon-colour\); opacity: var\(--ribbon-fill\);/);
  assert.match(css, /\.tile-facts\.filled \.stage\.feedback-in, \.tile-facts\.filled \.age \{ color: (?:var\(--ink-primary\)|#000000); \}/);
  const page = readFileSync(new URL('./web/page-console.mjs', import.meta.url), 'utf8');
  assert.match(page, /--ribbon-colour', look\.border/);
  // Black over the stage colour at the ceiling, on white: contrast of 4.5 or better.
  const ink = /--ink-primary: (#[0-9a-f]{6})/.exec(css)[1];
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  for (const colour of ['#cc0000', '#808080', '#ffd500', '#00cc00', '#03dffc', '#db6300', '#0033cc']) {
    const mixed = '#' + hex(colour).map((c) => Math.round(c * RIBBON_FILL_CEILING + 255 * (1 - RIBBON_FILL_CEILING)).toString(16).padStart(2, '0')).join('');
    assert.ok(contrast(ink, mixed) >= 4.5, `${ink} reads on ${colour} at the ceiling (${mixed})`);
  }
});

test('the ribbon says Round N: send-backs plus one, the count itself in Rework, and the other words stay (SP-779)', () => {
  const round = (status, sentBack) => consoleRound({ status, sentBack });
  for (const s of ['Requested', 'Queued', 'Building', 'In review']) {
    assert.equal(round(s, 0), 1);
    assert.equal(round(s, 1), 2);
    assert.equal(round(s, 5), 6);
    assert.equal(round(s, undefined), 1);
    assert.equal(round(s, 'x'), 1);
  }
  assert.equal(round('Rework', 1), 1);
  assert.equal(round('Rework', 2), 2);
  assert.equal(round('Rework', undefined), 1);
  for (const s of ['Needs your input', 'Ready to launch', 'Live']) assert.equal(round(s, 3), null);
  const b = renderConsoleTile(consoleTicket({ status: 'Building', sentBack: 1 }), ALPHA, CONSOLE_NOW);
  assert.match(b, /<span class="fact stage" data-stage="Building" title="Building, round 2">Round 2<\/span>/);
  assert.match(b, /aria-label="[^"]*Building, round 2;/);
  assert.match(renderConsoleTile(consoleTicket({ status: 'Rework', sentBack: 2 }), ALPHA, CONSOLE_NOW), />Round 2<\/span>/);
  assert.match(renderConsoleTile(consoleTicket({ status: 'Live' }), ALPHA, CONSOLE_NOW), />Live<\/span>/);
  assert.match(renderConsoleTile(consoleTicket({ status: 'Needs your input' }), ALPHA, CONSOLE_NOW), />Needs Input<\/span>/);
});

// ── Link icons between Queued tiles (SP-780) ─────────────────────────────────

const waits = (id, on, over = {}) => consoleTicket({ id, name: `Name of ${id}`, waitsFor: on.map((t) => (typeof t === 'string' ? { id: t, name: `Name of ${t}`, status: 'Queued', why: ['(Both change `a.css`.)'] } : t)), ...over });

test('linkIconsOf: one gap icon for two neighbours, one corner icon for a waiting tile whose other end is not beside it (SP-780)', () => {
  const a = waits('AL-1', []);
  const b = waits('AL-2', ['AL-1']);
  const far = waits('AL-3', ['AL-1', 'AL-8', 'AL-9']);
  const tiles = [{ ticket: a, col: 1, row: 0 }, { ticket: b, col: 0, row: 0 }, { ticket: far, col: 0, row: 3 }];
  const icons = linkIconsOf(tiles);
  const gap = icons.filter((i) => i.kind === 'gap');
  const corner = icons.filter((i) => i.kind === 'corner');
  assert.deepEqual(gap.map((i) => i.ids), [['AL-1', 'AL-2']]);
  assert.deepEqual(corner.map((i) => [i.id, i.links.map((l) => l.target.id)]), [['AL-3', ['AL-1', 'AL-8', 'AL-9']]], 'all three of its links, none in a neighbour');
  const below = linkIconsOf([{ ticket: a, col: 0, row: 0 }, { ticket: b, col: 0, row: 1 }]);
  assert.equal(below.length, 1, 'one above the other is a neighbour too');
  assert.equal(linkIconsOf([{ ticket: a, col: 0, row: 0 }, { ticket: b, col: 1, row: 1 }])[0].kind, 'corner', 'a diagonal is not a neighbour');
  assert.deepEqual(linkIconsOf([{ ticket: waits('AL-5', []), col: 0, row: 0 }]), []);
});

test('linkIconsOf: two tickets that wait on each other share one gap icon and it ends (SP-780)', () => {
  const x = waits('AL-1', ['AL-2']);
  const y = waits('AL-2', ['AL-1']);
  const icons = linkIconsOf([{ ticket: x, col: 0, row: 0 }, { ticket: y, col: 1, row: 0 }]);
  assert.equal(icons.length, 1);
  assert.equal(icons[0].links.length, 2);
  assert.equal(linkIconLabel(icons[0]), 'Why AL-1 waits on AL-2; Why AL-2 waits on AL-1');
  assert.deepEqual(linkIconsOf([{ ticket: waits('AL-4', ['AL-4']), col: 0, row: 0 }]), [], 'a ticket naming itself draws nothing');
});

test('renderConsole draws link icons in Queued only, beside the tiles, each a button with a spoken name (SP-780)', () => {
  const answer = { projects: [ALPHA], tickets: [
    waits('AL-1', []), waits('AL-2', ['AL-1']),
    waits('AL-5', ['AL-1'], { status: 'Building' }),
  ] };
  const html = renderConsole(answer, CONSOLE_NOW);
  const queued = html.split('<section class="map-area"').find((x) => x.includes('data-area="Queued"'));
  assert.match(queued, /<button type="button" class="link-icon" data-link="gap" data-tiles="AL-1 AL-2" aria-label="Why AL-2 waits on AL-1">/);
  assert.equal([...html.matchAll(/class="link-icon"/g)].length, 1, 'no other stage has one');
  const button = /<button type="button" class="link-icon"[\s\S]*?<\/button>/.exec(html)[0];
  assert.match(button, /<span class="link-why-text" hidden>/, 'the box text rides hidden inside it');
  assert.match(button, /stroke-width="1"/);
  assert.ok(!/<a [^>]*class="tile[^"]*"[^>]*>(?:(?!<\/a>)[\s\S])*link-icon/.test(html), 'never inside a tile, which is itself a link');
});

test('linkWhyHtml: who waits on whom with names and stage, each reason, or "The ticket does not say why."; every ticket word escaped (SP-780)', () => {
  const html = linkWhyHtml({ waiter: { id: 'AL-2', name: '<b>Two</b>' }, target: { id: 'AL-1', name: 'One & "only"', status: 'Building', why: ['Both change `x`.', 'Both are parts of one request, AL-9.'] } });
  assert.match(html, /<p class="link-why-head"><a href="\/t\/AL-2">AL-2<\/a> waits on <a href="\/t\/AL-1">AL-1<\/a><\/p>/);
  assert.match(html, /AL-1: One &amp; &quot;only&quot; \(now in Building\)/);
  assert.match(html, /&lt;b&gt;Two&lt;\/b&gt;/);
  assert.ok(html.indexOf('Both change') < html.indexOf('one request'), 'in the Scope\'s order');
  assert.match(linkWhyHtml({ waiter: { id: 'AL-2', name: 'T' }, target: { id: 'AL-1', name: 'O', status: 'Queued', why: [] } }), new RegExp(`<li>${LINK_NO_REASON}</li>`));
  const lost = linkWhyHtml({ waiter: { id: 'AL-2', name: 'T' }, target: { id: 'AL-7', name: null, status: null, why: [], unreadable: true } });
  assert.match(lost, /AL-7: could not be read/);
  assert.doesNotMatch(lost, /does not say why/, 'no reason is guessed for a ticket nobody can read');
  const hidden = linkWhyHtml({ waiter: { id: 'AL-2', name: 'T' }, target: { id: 'BE-1', name: null, status: null, why: [] } });
  assert.doesNotMatch(hidden, /could not be read|does not say why|now in/);
});

test('a link icon is as big as a fifth of its tile, between 10 and 16 pixels (SP-780)', () => {
  assert.equal(linkIconSize(37), LINK_ICON_MIN);
  assert.equal(linkIconSize(0), LINK_ICON_MIN);
  assert.equal(linkIconSize(NaN), LINK_ICON_MIN);
  assert.equal(linkIconSize(65), 13);
  assert.equal(linkIconSize(900), 16);
});

test('placeLinkIcon: a gap icon sits on the middle of its gap, a corner icon on its tile corner, with no search (SP-780)', () => {
  const a = { left: 0, top: 0, right: 100, bottom: 100 };
  const b = { left: 104, top: 0, right: 204, bottom: 100 };
  assert.deepEqual(placeLinkIcon({ kind: 'gap', size: 10, tiles: [a, b] }), { x: 102, y: 50 });
  const below = { left: 0, top: 104, right: 100, bottom: 204 };
  assert.deepEqual(placeLinkIcon({ kind: 'gap', size: 10, tiles: [a, below] }), { x: 50, y: 102 });
  assert.deepEqual(placeLinkIcon({ kind: 'corner', size: 10, tiles: [a] }), { x: 0, y: 0 });
  assert.equal(placeLinkIcon({ kind: 'gap', size: 10, tiles: [] }), null);
  // Words in the way change nothing: the icon stays on its own gap.
  const full = { left: 90, top: 10, right: 114, bottom: 90 };
  assert.deepEqual(placeLinkIcon({ kind: 'gap', size: 10, tiles: [a, b], avoid: [full] }), { x: 102, y: 50 });
});

test('the link icons are placed again when a slide ends, and the resize observer ignores an unchanged size and a slide in progress (SP-780)', () => {
  const page = readFileSync(WEB('page-console.mjs'), 'utf8');
  assert.match(page, /placeLinks = icons\.length \? place : null;/);
  assert.match(page, /setTimeout\(\(\) => placeLinks\?\.\(\), SLIDE_MS \+ 150\)/);
  assert.match(page, /if \(w === lastW && h === lastH\) return;/);
  assert.match(page, /placeLinkIcon\(\{ kind: icon\.dataset\.link, size, tiles: /);
  assert.match(page, /if \(!map\.querySelector\('\.tile-moving'\)\) place\(\);/);
});

test('the Console page wires the link icons: a dialog, keyboard use through a button, focus back, outlined tiles, and the redraw hold covers the open dialog (SP-780)', () => {
  const page = readFileSync(WEB('page-console.mjs'), 'utf8');
  assert.match(page, /<dialog class="link-why" aria-labelledby="link-why-title">\s*<form method="dialog">\s*<button type="submit" class="close" aria-label="Close">×<\/button>/);
  assert.match(page, /<h2 id="link-why-title" tabindex="-1">Why It Waits<\/h2>/);
  assert.match(page, /wireLinkIcons\(\);/);
  assert.match(page, /dialog\.showModal\(\)/);
  assert.match(page, /addEventListener\('close', \(\) => opener\?\.focus\(\)\)/);
  assert.match(page, /classList\.toggle\('link-joined', on\)/);
  assert.doesNotMatch(page, /link-icon[^\n]*style="/, 'no inline style in the HTML');
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /\.map-area > \.tiles \.link-icon \{[^}]*pointer-events: auto;[^}]*z-index: 3;/);
  assert.match(css, /\.map-area > \.tiles \.link-icon \{[^}]*min-width: 10px; min-height: 10px;/);
  assert.match(css, /\.console-map \.tile\.link-joined \{ outline: 2px solid var\(--focus-ring-color\)/);
  assert.match(css, /dialog\.link-why \{[^}]*min-width: min\(\d+px, 100%\);/);
  const app = readFileSync(WEB('app.mjs'), 'utf8');
  assert.match(app, /dialog: Boolean\(main\.querySelector\('dialog\[open\]'\)\)/, 'an open dialog holds the minute\'s redraw');
});

test('a hung-up ticket carries the red dot, its popup lines and its spoken reason on the Console and Lanes; any other ticket carries none (SP-816)', () => {
  const hangup = { reason: 'Nothing has changed <b>in</b> 5 hours.', move: 'The build loop', since: '2026-12-01T00:00:00Z', holdsUp: 6 };
  const hung = renderConsoleTile(consoleTicket({ hangup }), ALPHA, CONSOLE_NOW);
  assert.match(hung, /<span class="hangup-dot" aria-hidden="true"><\/span>/);
  assert.match(hung, /aria-label="[^"]*; hung up: Nothing has changed &lt;b&gt;in&lt;\/b&gt; 5 hours\.">/);
  const popup = renderTilePopup(consoleTicket({ hangup }), CONSOLE_NOW);
  assert.match(popup, /Hung Up<\/span> Nothing has changed &lt;b&gt;in&lt;\/b&gt; 5 hours\./);
  assert.match(popup, /Whose Move<\/span> The build loop/);
  assert.match(popup, /Holds Up<\/span> 6 tickets/);
  assert.doesNotMatch(renderTilePopup(consoleTicket({ hangup: { ...hangup, holdsUp: 0 } }), CONSOLE_NOW), /Holds Up/);
  const lane = renderLaneTile({ ...consoleTicket({ hangup }), waiting: false }, ALPHA, 'Building');
  assert.match(lane, /hangup-dot/);
  assert.match(lane, /; hung up: /);
  for (const none of [consoleTicket(), consoleTicket({ hangup: null })]) {
    assert.equal(renderHangupDot(none), '');
    assert.doesNotMatch(renderConsoleTile(none, ALPHA, CONSOLE_NOW), /hangup|hung up/);
    assert.doesNotMatch(renderTilePopup(none, CONSOLE_NOW), /Hung Up/);
  }
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /\.tile \.hangup-dot \{[^}]*top: 50%; left: 50%;[^}]*width: var\(--hangup-dot-share\); min-width: var\(--hangup-dot-min\);[^}]*translate\(-50%, -50%\)/);
  assert.match(css, /--hangup-dot-min: 8px;/);
});

test('the hang-up check says so on both pages when it has not run or is over 15 minutes old (SP-816)', () => {
  const at = Date.parse('2026-12-28T20:00:00Z');
  assert.match(renderHangupStale(null, at), /Hangup check has not run\./);
  assert.match(renderHangupStale('garbage', at), /Hangup check has not run\./);
  assert.equal(renderHangupStale(new Date(at - HANGUP_STALE_MS).toISOString(), at), '');
  assert.equal(renderHangupStale(new Date(at - 60000).toISOString(), at), '');
  const old = renderHangupStale(new Date(at - HANGUP_STALE_MS - 1000).toISOString(), at);
  assert.match(old, /Hangup check last ran at Dec 28, 2026, 12:44 PM MST\./);
});

test('an open Lanes page says the check went stale the beat it does, with no redraw (SP-816)', () => {
  const at = Date.parse('2026-12-28T20:00:00Z');
  const checked = new Date(at - 14.2 * 60000).toISOString();
  // A stand-in for the page: one `.lanes` element, and the stale line once it is added.
  const root = {
    line: null,
    querySelector(sel) { return sel === '.lanes' ? { insertAdjacentHTML: (_where, html) => { root.line = html; } } : sel === '.hangup-stale' ? (root.line ? { remove: () => { root.line = null; } } : null) : null; },
  };
  setLanesCheck(checked);
  assert.equal(syncHangupStale(root, at), false, 'fresh: nothing added');
  assert.equal(syncHangupStale(root, at + 60000), true, 'a minute later it is over 15 minutes old');
  assert.match(root.line, /Hangup check last ran at /);
  assert.equal(syncHangupStale(root, at + 120000), false, 'already showing: left alone');
  setLanesCheck(new Date(at + 120000).toISOString());
  assert.equal(syncHangupStale(root, at + 120000), true, 'a new check clears it');
  assert.equal(root.line, null);
  setLanesCheck(undefined);
  assert.equal(syncHangupStale(root, at + 99999999), false, 'a page that is not Lanes is left alone');
  const app = readFileSync(WEB('app.mjs'), 'utf8');
  assert.match(/async function refreshPage\(\) \{[\s\S]*?\n\}/.exec(app)[0], /clearStale\(\);\s*[^\n]*\n\s*syncHangupStale\(main\);/, 'every beat checks the line before comparing the answers');
});

test('a hung-up ticket folded into "+N More" or the Lanes "+N" still shows a dot and says so (SP-816)', () => {
  const hangup = { reason: 'Stuck.', move: 'The build loop', since: '2026-12-01T00:00:00Z', holdsUp: 0 };
  const many = Array.from({ length: 150 }, (_, i) => consoleTicket({ id: `AL-${i + 1}`, status: 'Queued', ...(i === 149 ? { hangup } : {}) }));
  const html = renderConsole({ tickets: many, hangupsCheckedAt: new Date(CONSOLE_NOW).toISOString() }, CONSOLE_NOW);
  const more = /<details class="tile more[\s\S]*?<\/details>/.exec(html)[0];
  assert.match(more, /<summary aria-label="\d+ more in Queued; 1 hung up">\+\d+ More<span class="hangup-dot"/);
  assert.match(more, /<li class="hung"><a href="\/t\/AL-150">AL-150<\/a><span class="hangup-dot"/);
  assert.doesNotMatch(html.replace(more, ''), /hangup-dot[^>]*><\/span>[\s\S]*AL-1\b/, 'no dot on a ticket that is not hung up');
  const laneTile = renderLaneTile({ ...consoleTicket({ hangup }), waiting: false }, ALPHA, 'Queued');
  assert.match(laneTile, / data-hangup /);
  assert.doesNotMatch(renderLaneTile({ ...consoleTicket(), waiting: false }, ALPHA, 'Queued'), /data-hangup/);
  const tasks = readFileSync(WEB('page-tasks.mjs'), 'utf8');
  assert.match(tasks, /tile\.hasAttribute\('data-hangup'\)/);
  assert.match(tasks, /more\.classList\.toggle\('hung', hung\.count > 0\)/);
  assert.match(readFileSync(WEB('app.css'), 'utf8'), /\.lane-more\.hung::after \{[^}]*var\(--hangup-dot-fill\)/);
});

test('a ticket a hand-run session moves has a green dot that says so in words and holds its dialog; every other hung-up ticket stays red (SP-884)', async () => {
  assert.equal(HAND_RUN_MOVE, hangupRules.MOVES.HAND_RUN, 'the page\'s words are the check\'s');
  assert.ok((await import('node:fs')).readFileSync(new URL('../lib/hangup.js', import.meta.url), 'utf8').includes(`flag('${HAND_RUN_FREE_RULE}'`), 'the rule\'s name is the check\'s');
  const at = (move) => consoleTicket({ id: 'AL-7', name: 'Fix "x" <b>now</b>', summary: 'Do <i>this</i>.', hangup: { rule: 'hand-run-free', reason: 'Free 3 hours.', move, since: '2026-12-01T00:00:00Z', holdsUp: 0 } });
  for (const [key, move] of Object.entries(hangupRules.MOVES)) {
    assert.equal(/hangup-dot hand-run/.test(renderHangupDot(at(move))), key === 'HAND_RUN', move);
  }
  const t = at(HAND_RUN_MOVE);
  const tile = renderConsoleTile(t, ALPHA, CONSOLE_NOW);
  assert.match(tile, /; needs a hand-run session: Free 3 hours\.?; press P for a prompt to copy\.">/);
  assert.match(renderTilePopup(t, CONSOLE_NOW), /Click the green dot, or press P on the tile, for a prompt to copy/);
  assert.match(renderLaneTile({ ...t, waiting: false }, ALPHA, 'Queued'), /press P for a prompt to copy\.">/);
  assert.doesNotMatch(tile, /hung up|<button/i, 'no button inside the tile\'s link');
  assert.match(renderTilePopup(t, CONSOLE_NOW), /Needs a Hand-Run Session<\/span> Free 3 hours\./);
  assert.match(tile, /hand-run-title">AL-7: Fix &quot;x&quot; &lt;b&gt;now&lt;\/b&gt;</);
  assert.match(tile, /hand-run-summary">Do &lt;i&gt;this&lt;\/i&gt;\.</);
  assert.match(tile, /hand-run-reason">Free 3 hours\.</);
  assert.ok(tile.includes(`hand-run-prompt">${escapeHtml(handRunPrompt(t, ALPHA.name))}<`));
  const lane = renderLaneTile({ ...t, waiting: false }, ALPHA, 'Queued');
  assert.match(lane, / data-hangup="hand-run" /);
  assert.match(lane, /hangup-dot hand-run/);
});

test('the hand-run prompt says no loop will pick it up only for a ticket free for hand-run sessions, else tells the session to check first (SP-884)', () => {
  const free = handRunPrompt({ id: 'AL-7', name: 'x', hangup: { rule: 'hand-run-free', reason: 'Free.', move: HAND_RUN_MOVE } });
  assert.match(free, /No loop will pick it up\./);
  for (const rule of ['quiet', 'pr-open-building', '']) {
    const other = handRunPrompt({ id: 'AL-7', name: 'x', hangup: { rule, reason: 'Quiet.', move: HAND_RUN_MOVE } });
    assert.doesNotMatch(other, /No loop will pick it up/, rule);
    assert.match(other, /First check that nobody else, session or loop, is working on it\./, rule);
  }
  assert.doesNotMatch(handRunPrompt({ id: 'AL-7', name: 'x' }), /No loop will pick it up/, 'no answer, no promise');
});

test('the hand-run prompt names the ticket, its project and its title on one line (SP-884)', () => {
  assert.equal(handRunPrompt({ id: 'AL-7', name: 'Fix\n  "x"', hangup: { rule: 'hand-run-free', reason: 'Free.', move: HAND_RUN_MOVE } }, 'Alpha'),
    'Take ticket AL-7 (Alpha), "Fix "x"", as a hand-run session. No loop will pick it up. Read the ticket, its comments and its pull request if it has one, then carry on from where it stands, following the project\'s CLAUDE.md. Work in your own worktree. Stop when it is in review or needs an answer from me, and tell me in plain words which.');
  assert.match(handRunPrompt({ id: 'AL-7', name: 'x' }), /^Take ticket AL-7, "x", as/);
});

test('a "+N" dot is green only when every hung-up ticket it hides is a hand-run session\'s (SP-884)', () => {
  assert.deepEqual(hangupsHidden([]), { count: 0, handRun: false, spoken: '' });
  assert.deepEqual(hangupsHidden([true]), { count: 1, handRun: true, spoken: '1 needs a hand-run session' });
  assert.deepEqual(hangupsHidden([true, true]), { count: 2, handRun: true, spoken: '2 need a hand-run session' });
  assert.deepEqual(hangupsHidden([true, false]), { count: 2, handRun: false, spoken: '2 hung up' });
  const hangup = (move) => ({ reason: 'Free.', move, since: '2026-12-01T00:00:00Z', holdsUp: 0 });
  const moreOf = (last) => {
    const many = Array.from({ length: 150 }, (_, i) => consoleTicket({ id: `AL-${i + 1}`, status: 'Queued', ...(i === 149 ? { hangup: hangup(HAND_RUN_MOVE) } : i === 148 && last ? { hangup: hangup(last) } : {}) }));
    return /<details class="tile more[\s\S]*?<\/details>/.exec(renderConsole({ tickets: many }, CONSOLE_NOW))[0];
  };
  assert.match(moreOf(null), /1 needs a hand-run session">\+\d+ More<span class="hangup-dot hand-run"/);
  assert.match(moreOf(null), /<button type="button" class="hangup-open" aria-haspopup="dialog" aria-label="AL-150 needs a hand-run session: Free\. Show the prompt">/);
  assert.match(moreOf('The relay'), /2 hung up">\+\d+ More<span class="hangup-dot" /);
});

test('a green dot opens its dialog instead of the ticket, and copies the prompt shown from inside the dialog (SP-884)', () => {
  const page = readFileSync(WEB('page-console.mjs'), 'utf8');
  assert.match(page, /e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*openHandRun\(from\);\s*\}, true\);/, 'caught before the page follows the tile\'s link');
  assert.match(page, /copyText\(dialog\.querySelector\('\.hand-run-copy code'\)\.textContent, copy, dialog\)/);
  assert.match(page, /copied \? 'Prompt copied' : 'Prompt not copied'/);
  assert.match(page, /main\.append\(dialog\)/, 'inside main, so an open one holds the minute\'s redraw');
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /a\.tile > \.hangup-dot\.hand-run \{ pointer-events: auto;/);
  assert.match(css, /\.lane-more\.hung\.hand-run::after \{ background: var\(--hangup-dot-hand-run\); \}/);
});

test('a sent-back ticket\'s spoken label ends with the hung-up reason (SP-816)', () => {
  const hangup = { reason: 'Stuck.', move: '', since: '2026-12-01T00:00:00Z', holdsUp: 0 };
  const label = /aria-label="([^"]*)"/.exec(renderConsoleTile(consoleTicket({ hangup, sentBack: 2 }), ALPHA, CONSOLE_NOW))[1];
  assert.match(label, /; hung up: Stuck\.$/);
});

test('SP-792: no rule hides a stage ribbon on a compact or tiny tile; it is an overlay', () => {
  const css = drawnCss();
  for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const one of selector.split(',').map((x) => x.trim())) {
      if (/tile-(compact|tiny)/.test(one) && /\.tile-facts$/.test(one)) {
        assert.doesNotMatch(body, /display:\s*none|visibility:\s*hidden/, `${one} must not hide the ribbon`);
      }
    }
  }
  assert.match(css, /\.tile-facts\[data-fill\] \{ position: absolute; left: 0; right: 0; bottom: 0;/);
  assert.match(css, /\.tile-compact \.tile-facts \.stage, \.tile-compact \.tile-facts \.next, \.tile-tiny \.tile-facts \.fact \{ display: none; \}/);
  // The stage word stays in the HTML at every size, so the page can colour the ribbon through it.
  for (const size of ['tile-compact', 'tile-tiny']) {
    const html = renderConsoleTile(consoleTicket({ status: 'In review' }), ALPHA, CONSOLE_NOW, { size });
    assert.match(html, new RegExp(`<a class="tile ${size}"`));
    assert.match(html, /data-stage="In review"/);
    assert.match(html, /<span class="tile-facts" data-fill=/);
  }
});

test('SP-792: a Live tile (no data-fill) shows no ribbon on a compact or tiny tile and keeps its number centred on the full height', () => {
  const css = drawnCss();
  assert.match(css, /\.tile-compact \.tile-facts:not\(\[data-fill\]\), \.tile-tiny \.tile-facts:not\(\[data-fill\]\) \{ display: none; \}/);
  assert.match(css, /\.tile-compact \.tile-number, \.tile-tiny \.tile-number \{ top: 0; bottom: 0;/);
  assert.match(css, /\.tile-compact:has\(\.tile-facts\[data-fill\]\) \.tile-number \{ bottom: 1\.5rem; \}/);
  assert.match(css, /\.tile-tiny:has\(\.tile-facts\[data-fill\]\) \.tile-number \{ bottom: 0\.25rem; \}/);
  for (const size of ['tile-compact', 'tile-tiny']) {
    const html = renderConsoleTile(consoleTicket({ status: 'Live' }), ALPHA, CONSOLE_NOW, { size });
    assert.match(html, /<span class="tile-facts">/);
    assert.doesNotMatch(html, /data-fill=/);
  }
});

test('SP-792: a held medium tile keeps the Waiting badge, the number and the ribbon clear of each other', () => {
  const css = drawnCss();
  assert.match(css, /\.tile-compact \{ --tile-ribbon-height: 1rem; \}/);
  assert.match(css, /\.tile-compact \.tile-held \{ top: 0\.1rem; line-height: 1; \}/);
  assert.match(css, /\.tile-compact:has\(\.tile-held\) \.tile-number \{ top: 1rem; line-height: 1; \}/);
  const html = renderConsoleTile(consoleTicket({ status: 'Queued', hold: { reasons: ['waits on al-3 (still open)'] } }), ALPHA, CONSOLE_NOW, { size: 'tile-compact' });
  assert.match(html, /<span class="tile-held">Waiting<\/span>/);
});

test('SP-792: a held medium tile keeps a long ticket number on one line so the ribbon never cuts it', () => {
  const css = drawnCss();
  assert.match(css, /\.tile-compact:has\(\.tile-held\) \.tile-number \{ white-space: nowrap; font-size: min\(0\.82rem, max\(0\.65rem, 1\.1vw\)\); \}/);
  assert.match(css, /\.tile-compact \.tile-held \{ font-size: 0\.65rem; padding: 0 0\.15rem; \}/);
});

test('the Live area places number times (the pipeline video) the same as ISO times (the Console)', () => {
  const live = MAP_AREAS.find((a) => a.status === 'Live');
  const base = Date.parse('2026-11-12T00:00:00.000Z');
  const make = (n, asNumber) => Array.from({ length: n }, (_, i) => {
    const at = base + i * 3600000;
    return consoleTicket({ id: `AL-${i + 1}`, status: 'Live', stageSince: asNumber ? at : new Date(at).toISOString() });
  });
  for (const n of [4, 70]) {
    const iso = placeArea(live, make(n, false), CONSOLE_NOW);
    const num = placeArea(live, make(n, true), CONSOLE_NOW);
    const ids = (p) => p.tiles.map((x) => `${x.ticket.id}@${x.col},${x.row}`);
    assert.deepEqual(ids(num), ids(iso));
    assert.deepEqual((num.more?.hidden || []).map((t) => t.id), (iso.more?.hidden || []).map((t) => t.id));
  }
  const four = placeArea(live, make(4, true), CONSOLE_NOW).tiles.slice().sort((a, b) => a.col - b.col).map((x) => x.ticket.id);
  assert.deepEqual(four, ['AL-1', 'AL-2', 'AL-3', 'AL-4']);
  const crowd = placeArea(live, make(70, true), CONSOLE_NOW);
  assert.ok(crowd.more.hidden.every((t) => Number(t.id.slice(3)) <= crowd.more.hidden.length));
});
