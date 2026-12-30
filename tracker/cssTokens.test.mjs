// The tracker page's sizes and colours come from tokens (docs/UI_DOCTRINE.md
// section 2, SP-320): every colour, font size, corner and gap in
// tracker/web/app.css is a named value defined once in :root, with
// StarCaster's names and values, and every icon is drawn at stroke 1
// (section 10). This reads the stylesheet and the page's own source and names
// each rule that breaks it, so a new `color: #333` fails `npm run verify`
// instead of reaching the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { declarationsOf, rootTokens, resolveColour } from './cssTokens.mjs';
import { contrast } from './web/render-common.mjs';
import { PAGE_SCRIPTS, RENDER_SCRIPTS, pageScript } from './pageScripts.mjs';

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const CSS = read('./web/app.css');

/** UI_DOCTRINE section 2's tokens, named and valued as it lists them. */
const DOCTRINE_TOKENS = {
  '--text-xs': '0.75rem', '--text-sm': '0.82rem', '--text-base': '0.9rem', '--text-md': '1rem',
  '--text-lg': '1.1rem', '--text-xl': '1.25rem', '--text-2xl': '1.5rem', '--text-3xl': '2rem', '--text-4xl': '2.875rem',
  '--page-title-size': 'var(--text-2xl)', '--tasks-title-size': '1.75rem', '--page-desc-size': 'var(--text-sm)',
  '--leading-tight': '1.25', '--leading-normal': '1.5',
  '--ink-primary': '#000000', '--ink-secondary': '#475569', '--ink-muted': '#5f6e85', '--ink-warning': '#b45309',
  '--border-strong': '#475569', '--border-black': '#000000',
  '--bg-page': '#ffffff', '--bg-surface': '#ffffff', '--bg-input': '#f7f9fc', '--bg-hover': '#f1f5f9',
  '--status-ok': '#16a34a', '--status-ok-bg': '#dcfce7', '--status-ok-ink': '#15803d',
  '--status-warn': '#d97706', '--status-warn-bg': '#fef3c7', '--status-warn-ink': 'var(--ink-warning)',
  '--focus-ring-color': '#2563eb', '--tab-selected': '#0a74bd', '--mark-bg': '#fff3b0',
  '--space-1': '4px', '--space-2': '6px', '--space-3': '8px', '--space-4': '12px',
  '--space-5': '16px', '--space-6': '24px', '--space-7': '32px', '--space-8': '48px',
  '--radius-btn': '10px', '--radius-input': '8px', '--radius-container': '20px',
};

/** A value with every `var(--x, fallback)` fallback removed: a literal there is allowed (UI_DOCTRINE 2). */
function withoutFallbacks(value) {
  let out = value;
  for (let before; before !== out;) {
    before = out;
    out = out.replace(/var\((--[\w-]+)\s*,[^()]*(?:\([^()]*\)[^()]*)*\)/g, 'var($1)');
  }
  return out;
}

const COLOUR_LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(|\b(?:white|black|red|green|blue|yellow|orange|purple|grey|gray|silver|navy|maroon|olive|teal|aqua|fuchsia|lime|pink|gold|brown)\b/i;
const COLOUR_PROPS = /^(?:color|background(?:-color)?|border(?:-(?:top|right|bottom|left|block|inline))?(?:-color)?|outline(?:-color)?|box-shadow|text-shadow|text-decoration(?:-color)?|caret-color|accent-color|fill|stroke|column-rule(?:-color)?)$/;
const TOKEN_ONLY = (value) => /^(?:var\(--[\w-]+\)|calc\([^;]*var\(--[\w-]+\)[^;]*\)|0|inherit|initial|unset)$/.test(value.trim());

const outsideRoot = declarationsOf(CSS).filter((d) => d.selector !== ':root');

test('the stylesheet was read: a broken parser must not pass the check by finding nothing', () => {
  assert.ok(outsideRoot.length > 500, `only ${outsideRoot.length} declarations found outside :root`);
  assert.ok(outsideRoot.some((d) => d.property === 'font-size'), 'font sizes found');
});

test(':root defines every token UI_DOCTRINE section 2 lists, with its value', () => {
  const tokens = rootTokens(CSS);
  const wrong = Object.entries(DOCTRINE_TOKENS)
    .filter(([name, value]) => tokens.get(name) !== value)
    .map(([name, value]) => `${name}: wanted ${value}, found ${tokens.get(name) ?? '(missing)'}`);
  assert.deepEqual(wrong, []);
});

test('no literal colour outside :root (a var() fallback is allowed)', () => {
  const found = outsideRoot
    .filter((d) => (COLOUR_PROPS.test(d.property) || d.property.startsWith('--')) && COLOUR_LITERAL.test(withoutFallbacks(d.value).replace(/var\(--[\w-]+\)/g, "var()")))
    .map((d) => `${d.selector} { ${d.property}: ${d.value} }`);
  assert.deepEqual(found, [], 'give each colour a token in :root');
});

test('every font size, corner and gap outside :root is a token', () => {
  const found = outsideRoot
    .filter((d) => /^(?:font-size|border(?:-(?:top|bottom)-(?:left|right))?-radius|gap|row-gap|column-gap)$/.test(d.property))
    .filter((d) => !d.value.trim().split(/\s+(?![^(]*\))/).every(TOKEN_ONLY))
    .map((d) => `${d.selector} { ${d.property}: ${d.value} }`);
  assert.deepEqual(found, [], 'use --text-*, --radius-* or --space-*');
  const shorthand = outsideRoot.filter((d) => d.property === 'font' && !/^(?:inherit|var\(--[\w-]+\))$/.test(d.value.trim()));
  assert.deepEqual(shorthand.map((d) => `${d.selector} { font: ${d.value} }`), [], 'a font shorthand would carry a literal size');
});

test('every token used is defined in :root, or is one the page sets at run time', () => {
  const tokens = rootTokens(CSS);
  const runTime = new Set(['--stage-tint', '--stage-text', '--stage-border', '--feature', '--area', '--at-x', '--at-y', '--at-w', '--at-h', '--at-size', '--at-fade', '--detour', '--glide-from', '--glide-to', '--glide-ms', '--pulse-delay', '--lane-size', '--ribbon-colour', '--ribbon-fill', '--link-x', '--link-y', '--link-size']);
  const used = new Set([...CSS.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]));
  assert.deepEqual([...used].filter((name) => !tokens.has(name) && !runTime.has(name)), []);
});

test('the token reader resolves a token to its colour, through another token', () => {
  assert.equal(resolveColour(CSS, 'var(--ink-error)'), '#cc0000');
  assert.equal(resolveColour(CSS, '#abc'), '#abc');
  assert.equal(resolveColour(CSS, 'var(--no-such-token)'), null);
});

test('every icon is drawn at stroke 1 (UI_DOCTRINE section 10)', () => {
  const found = [];
  for (const name of [...PAGE_SCRIPTS.map((page) => `web/${page}`), ...RENDER_SCRIPTS.map((name) => `web/${name}`), 'web/index.html']) {
    for (const m of read(`./${name}`).matchAll(/stroke-width="([^"]*)"/g)) if (m[1] !== '1') found.push(`${name}: stroke-width="${m[1]}"`);
  }
  assert.deepEqual(found, []);
  assert.ok(pageScript().includes('stroke-width="1"'), 'the icons were found');
});

// The shared group (docs/UI_DOCTRINE.md section 2): the names and values every
// Alphire app draws its screens with. Spirality keeps its own list here, never
// a copy of the shared stylesheet (that repository is private, this one is
// public). The fingerprint is a SHA-256 of the sorted "name: value" lines; it
// and the commit below are updated together, in the pull request that brings
// Spirality to a new shared commit.
// The commit comes from `rulebookCommit` in spirality.project.json (SP-870), the one place a project records it.
const SHARED_FROM_COMMIT = JSON.parse(readFileSync(new URL('../spirality.project.json', import.meta.url), 'utf8')).rulebookCommit;
const SHARED_FINGERPRINT = '15a4425f10b3829626f18d1b7640b56c04acd2923140727fd5a5f55f16550ca9';
const SHARED = {
  '--font-sans': '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
  '--font-mono': 'ui-monospace, Menlo, monospace',
  '--text-xs': '0.75rem',
  '--text-sm': '0.82rem',
  '--text-base': '0.9rem',
  '--text-md': '1rem',
  '--text-lg': '1.1rem',
  '--text-xl': '1.25rem',
  '--text-2xl': '1.5rem',
  '--text-3xl': '2rem',
  '--text-4xl': '2.875rem',
  '--text-code': '0.9em',
  '--page-title-size': 'var(--text-2xl)',
  '--page-desc-size': 'var(--text-sm)',
  '--leading-tight': '1.25',
  '--leading-normal': '1.5',
  '--ink-primary': '#000000',
  '--ink-secondary': '#475569',
  '--ink-muted': '#5f6e85',
  '--ink-warning': '#b45309',
  '--ink-error': 'var(--btn-danger-flat)',
  '--link-ink': '#0066cc',
  '--border-strong': '#475569',
  '--border-black': '#000000',
  '--bg-page': '#ffffff',
  '--bg-surface': '#ffffff',
  '--bg-input': '#f7f9fc',
  '--bg-hover': '#f1f5f9',
  '--status-ok': '#16a34a',
  '--status-ok-bg': '#dcfce7',
  '--status-ok-ink': '#15803d',
  '--status-warn': '#d97706',
  '--status-warn-bg': '#fef3c7',
  '--status-warn-ink': 'var(--ink-warning)',
  '--focus-ring-color': '#2563eb',
  '--tab-selected': '#0a74bd',
  '--mark-bg': '#fff3b0',
  '--btn-text': '#ffffff',
  '--btn-green': '#00cc00',
  '--btn-green-hover': '#00a300',
  '--btn-green-disabled': '#aaccaa',
  '--btn-blue': '#0000cc',
  '--btn-blue-hover': '#0000a3',
  '--btn-blue-disabled': '#aaaacc',
  '--btn-danger-flat': '#cc0000',
  '--btn-danger-flat-hover': '#a30000',
  '--btn-danger-flat-disabled': '#ccaaaa',
  '--btn-secondary-bg': 'var(--bg-surface)',
  '--btn-secondary-ink': 'var(--ink-primary)',
  '--btn-secondary-border': 'var(--border-strong)',
  '--btn-secondary-hover-bg': 'var(--bg-hover)',
  '--btn-secondary-hover-border': 'var(--ink-primary)',
  '--btn-secondary-disabled-ink': '#94a3b8',
  '--btn-secondary-disabled-border': 'var(--border-strong)',
  '--message-success': '#2f855a',
  '--message-error': '#c53030',
  '--message-info': '#1a73e8',
  '--table-head-bg': '#000000',
  '--table-head-ink': '#ffffff',
  '--table-filter-bg': '#b8e0ff',
  '--table-filter-ink': '#0b3d7a',
  '--space-1': '4px',
  '--space-2': '6px',
  '--space-3': '8px',
  '--space-4': '12px',
  '--space-5': '16px',
  '--space-6': '24px',
  '--space-7': '32px',
  '--space-8': '48px',
  '--radius-sm': '4px',
  '--radius-input': '8px',
  '--radius-btn': '10px',
  '--radius-container': '20px',
  '--radius-pill': '999px',
  '--btn-height': '32px',
  '--btn-height-sm': '24px',
  '--btn-pad-x': '0.875rem',
  '--btn-pad-x-sm': '0.625rem',
  '--icon-btn-size': 'var(--btn-height)',
  '--icon-btn-size-sm': 'var(--btn-height-sm)',
  '--field-w-number': 'calc(6ch + 2rem)',
  '--field-w-short': 'calc(24ch + 2rem)',
  '--field-w-long': 'calc(48ch + 2rem)',
  '--field-pad-y': 'calc(0.55rem - 2px)',
  '--field-pad-x': '0.75rem',
  '--field-label-min': '140px',
  '--field-label-max': '16rem',
  '--table-head-pad-y': 'calc(0.65rem - 2px)',
  '--table-row-pad-y': '0.5rem',
  '--table-cell-pad-x': '0.85rem',
};
const sharedFingerprint = (entries) => createHash('sha256')
  .update(entries.slice().sort(([a], [b]) => a.localeCompare(b)).map(([name, value]) => `${name}: ${value}\n`).join('')).digest('hex');

test('the shared group in :root has every shared name at its shared value, and says which', () => {
  const tokens = rootTokens(CSS);
  const wrong = Object.entries(SHARED)
    .filter(([name, value]) => tokens.get(name) !== value)
    .map(([name, value]) => `${name}: shared value ${value}, found ${tokens.get(name) ?? '(missing)'}`);
  assert.deepEqual(wrong, [], `the shared group differs from the list (commit ${SHARED_FROM_COMMIT.slice(0, 7)})`);
});

test('the shared list matches its recorded fingerprint, so editing one value in both places is noticed', () => {
  assert.equal(sharedFingerprint(Object.entries(SHARED)), SHARED_FINGERPRINT,
    `the list changed: bring Spirality to a new shared commit on purpose, then record that commit and this fingerprint`);
});

test('the shared group comes first in :root, then Spirality\'s own, and the own group repeats no shared name', () => {
  const all = CSS.slice(CSS.indexOf(':root {'));
  const own = all.indexOf("Spirality's own:");
  assert.ok(own > 0, 'a Spirality own group follows the shared one');
  const before = new Set([...all.slice(0, own).matchAll(/^\s+(--[\w-]+):/gm)].map((m) => m[1]));
  const after = [...all.slice(own, all.indexOf('\n}')).matchAll(/^\s+(--[\w-]+):/gm)].map((m) => m[1]);
  assert.deepEqual([...before].sort(), Object.keys(SHARED).sort(), 'the shared group holds exactly the shared names');
  assert.deepEqual(after.filter((name) => before.has(name)), []);
});

test('the colours the shared values darkened can be read on the grounds they are drawn on', () => {
  const colour = (name) => resolveColour(CSS, `var(${name})`);
  for (const [ink, ground, least] of [
    ['--ink-muted', '--bg-surface', 4.5], ['--ink-muted', '--bg-input', 4.5], ['--ink-muted', '--bg-hover', 4.5],
    ['--tab-selected', '--bg-surface', 4.5],
    ['--btn-text', '--message-success', 4.5], ['--btn-text', '--message-error', 4.5],
    ['--status-warn-ink', '--status-warn-bg', 4.5],
    // SP-817: the words a hung-up List row holds, on its pink.
    ['--ink-primary', '--hangup-row-bg', 4.5], ['--ink-secondary', '--hangup-row-bg', 4.5], ['--link-ink', '--hangup-row-bg', 4.5], ['--ink-muted', '--hangup-row-bg', 4.5],
  ]) assert.ok(contrast(colour(ink), colour(ground)) >= least, `${ink} on ${ground}`);
});

test('every border value reads at 4.5 to 1 on the grounds it sits on, and --border-light stays gone (SP-868, rulebook 2.7)', () => {
  const colour = (name) => resolveColour(CSS, `var(${name})`);
  for (const border of ['--border-strong', '--btn-secondary-border', '--btn-secondary-disabled-border', '--btn-secondary-hover-border']) {
    for (const ground of ['--bg-page', '--bg-surface', '--bg-input', '--bg-hover']) {
      assert.ok(contrast(colour(border), colour(ground)) >= 4.5, `${border} on ${ground}`);
    }
  }
  assert.ok(!rootTokens(CSS).has('--border-light'), '--border-light is removed from :root');
  assert.ok(!CSS.includes('--border-light'), 'no rule in app.css uses --border-light');
  assert.ok(!read('./web/phone.css').includes('--border-light'), 'no rule in phone.css uses --border-light');
});

test('--btn-flat-ink is gone from the tracker, and no rule still writes a size the shared tokens name', () => {
  assert.ok(!rootTokens(CSS).has('--btn-flat-ink'));
  assert.ok(!CSS.includes('btn-flat-ink'));
  const same = outsideRoot.filter((d) => (d.selector === '.btn' && d.property === 'padding' && d.value === '0 0.875rem')
    || (d.selector === 'th, td' && d.property === 'padding' && d.value === '0.5rem 0.85rem'));
  assert.deepEqual(same, []);
});

/** The cards and pods UI_DOCTRINE section 2's "Corners" gives the 20px corner (SP-783). */
const CARD_SELECTORS = [
  '.title-row .pipeline-pod', '.filed-pod', 'section.add-task', '.ticket-box', '.files-made', '.comment',
  '.steps-card', '.description', '.setup-next', 'details.colex', 'details.group',
];
/** The round "i" buttons: 24px squares with the small corner (rulebook 3.8). */
const INFO_BUTTONS = ['button.section-info', '.quick .status-info', 'section.add-task .suggest-next button.suggestion-info-open'];

test('each card and pod outside Reporting uses the container corner (SP-783)', () => {
  const wrong = CARD_SELECTORS.map((sel) => {
    const found = outsideRoot.filter((d) => d.selector === sel && d.property === 'border-radius').map((d) => d.value.trim());
    return found.length === 1 && found[0] === 'var(--radius-container)' ? null : `${sel}: ${found.join(' | ') || '(no corner)'}`;
  }).filter(Boolean);
  assert.deepEqual(wrong, []);
});

test('a description inside the ticket box draws no corner of its own (SP-783)', () => {
  const inner = outsideRoot.filter((d) => d.selector === '.ticket-box > .description' && d.property === 'border-radius');
  assert.deepEqual(inner.map((d) => d.value.trim()), ['0']);
});

test('the three "i" buttons are 24px squares with the small corner (SP-783)', () => {
  const wrong = [];
  for (const sel of INFO_BUTTONS) {
    const get = (p) => outsideRoot.filter((d) => d.selector === sel && d.property === p).map((d) => d.value.trim()).join('');
    if (get('border-radius') !== 'var(--radius-sm)') wrong.push(`${sel}: corner ${get('border-radius') || '(none)'}`);
    if (get('width') !== 'var(--icon-btn-size-sm)' || get('height') !== 'var(--icon-btn-size-sm)') wrong.push(`${sel}: not a ${'--icon-btn-size-sm'} square`);
  }
  assert.deepEqual(wrong, []);
});
