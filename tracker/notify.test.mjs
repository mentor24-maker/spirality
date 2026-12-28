import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from './store.mjs';
import { startServer } from './server.mjs';
import {
  createNotifier, DEFAULT_FROM, digestText, nextDigestAt, previousDigestAt, handOverEmail, handOverEmailLine, handOverText, imessageSender, mailEnvFromDoppler, mailSettingsFromEnv,
  newestAsk, osascriptArgs, phonePageLinksOnly, resendSender, SEND_SCRIPT, textSettings,
} from './notify.mjs';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { pageUrlOf } from './server.mjs';
import trackerBus from '../lib/trackerBus.js';
import { cardAsk, tabTitle } from './web/render.mjs';

const PAGE = 'http://tracker.example:8787/';

/** A card as `ask` leaves it on a ticket: rules, the label and the ask in bold runs. */
const CARD = [
  "**DANE'S WORDS — the instruction behind this ticket**",
  '```',
  'make it tell me',
  '```',
  "**WHAT'S GOING ON**",
  'The build is done and needs a choice.',
  `**${'#'.repeat(29)}**`,
  '**NEEDED FROM DANE: pick Resend or Postmark**',
  `**${'#'.repeat(29)}**`,
].join('\n');

/**
 * A store, an operator and a loop with tokens, one project with one ticket,
 * and a server whose notifier sends through a fake. `fail` makes the fake
 * throw while it is true. Every email the fake accepted is in `mail`, every
 * log line in `lines`.
 */
async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-notify-'));
  const store = openStore(join(dir, 'tracker.db'));
  const dane = store.createActor({ kind: 'human', name: 'Dane' });
  const loop = store.createActor({ kind: 'machine', name: 'Loop' });
  const tokens = [store.issueToken(dane.id), store.issueToken(loop.id)];
  const loopToken = tokens[1];
  store.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: dane.id });
  store.updateProject('alpha', { handOverEmail: true });
  const ticket = store.fileTicket({ project: 'alpha', actor: loop.id, name: 'Make the thing', status: 'building' });
  const mail = [];
  const lines = [];
  const fake = { fail: false };
  const send = async (message) => {
    if (fake.fail) throw new Error('the mail service answered 503');
    mail.push(message);
  };
  const log = (line) => lines.push(line);
  const notifier = createNotifier({ store, send, to: 'dane@example.com', pageUrl: PAGE, log });
  const server = await startServer({ store, port: 0, log, notifier });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(method, path, body) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${loopToken}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const answer = { status: res.status, body: await res.json() };
    // The email goes out after the answer; wait for it before looking.
    await notifier.settled();
    return answer;
  }
  /** What `ask` does through the door: the card first, then the move and the assignment. */
  async function ask(id, status = 'needs your input') {
    assert.equal((await call('POST', `/tickets/${id}/comments`, { body: CARD })).status, 201);
    return call('PATCH', `/tickets/${id}`, { status, assignee: dane.id });
  }
  async function cleanup() {
    await new Promise((r) => server.close(r));
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
  return { store, dane, loop, tokens, ticket, mail, lines, fake, notifier, call, ask, cleanup };
}

test('one hand-over sends one email: ticket name, project, the card\'s ask, a link to the ticket page', async () => {
  const f = await fixture();
  try {
    const moved = await f.ask(f.ticket.id);
    assert.equal(moved.status, 200);
    assert.equal(f.mail.length, 1);
    const [email] = f.mail;
    assert.equal(email.to, 'dane@example.com');
    assert.equal(email.subject, 'Waiting on you: Make the thing');
    assert.match(email.text, /^Make the thing$/m);
    assert.match(email.text, /^Project: Alpha$/m);
    assert.match(email.text, /^Status: {2}Needs your input$/m);
    assert.match(email.text, /^Needed: {2}pick Resend or Postmark$/m);
    assert.match(email.text, /^Open it: http:\/\/tracker\.example:8787\/t\/AL-1$/m);
    assert.ok(f.lines.some((l) => l === 'hand-over email sent: AL-1 (needs your input) to TRACKER_NOTIFY_TO.'), f.lines.join('\n'));
  } finally { await f.cleanup(); }
});

test("a project with an alert email gets its hand-over there; the log names which address, never the address", async () => {
  const f = await fixture();
  try {
    f.store.updateProject('alpha', { alertEmail: 'alpha-alerts@example.com' });
    const moved = await f.ask(f.ticket.id);
    assert.equal(moved.status, 200);
    assert.equal(f.mail.length, 1);
    assert.equal(f.mail[0].to, 'alpha-alerts@example.com');
    assert.ok(f.lines.some((l) => l === "hand-over email sent: AL-1 (needs your input) to the project's alert email."), f.lines.join('\n'));
    assert.ok(!f.lines.join('\n').includes('@example.com'), 'no address in the log');
  } finally { await f.cleanup(); }
});

test('a project whose alert email is cleared goes back to TRACKER_NOTIFY_TO', async () => {
  const f = await fixture();
  try {
    f.store.updateProject('alpha', { alertEmail: 'alpha-alerts@example.com' });
    f.store.updateProject('alpha', { alertEmail: '' });
    await f.ask(f.ticket.id);
    assert.deepEqual(f.mail.map((m) => m.to), ['dane@example.com']);
  } finally { await f.cleanup(); }
});

test('never two emails for one hand-over: the same move again, a comment, another change all send nothing more', async () => {
  const f = await fixture();
  try {
    await f.ask(f.ticket.id);
    const again = await f.call('PATCH', `/tickets/${f.ticket.id}`, { status: 'needs your input', assignee: f.dane.id });
    assert.deepEqual(again.body.changed, []);
    await f.call('POST', `/tickets/${f.ticket.id}/comments`, { body: 'a note' });
    await f.call('PATCH', `/tickets/${f.ticket.id}`, { priority: 'high' });
    assert.equal(f.mail.length, 1);
    assert.deepEqual(f.notifier.pending(), []);
  } finally { await f.cleanup(); }
});

test('a move between machine statuses sends none', async () => {
  const f = await fixture();
  try {
    for (const status of ['in review', 'rework', 'queued', 'building', 'in review', 'live']) {
      assert.equal((await f.call('PATCH', `/tickets/${f.ticket.id}`, { status })).status, 200);
    }
    await f.call('POST', '/projects/alpha/tickets', { name: 'Another', status: 'queued' });
    assert.equal(f.mail.length, 0);
  } finally { await f.cleanup(); }
});

test('each hand-over is its own: Needs your input, then Ready to launch, sends two', async () => {
  const f = await fixture();
  try {
    await f.ask(f.ticket.id, 'needs your input');
    await f.ask(f.ticket.id, 'ready to launch');
    assert.deepEqual(f.mail.map((m) => /^Status: +(.*)$/m.exec(m.text)[1]), ['Needs your input', 'Ready to launch']);
  } finally { await f.cleanup(); }
});

test('a ticket filed straight into an operator status is a hand-over too', async () => {
  const f = await fixture();
  try {
    const filed = await f.call('POST', '/projects/alpha/tickets', { name: 'Filed for him', status: 'needs your input', assignee: f.dane.id });
    assert.equal(filed.status, 201);
    assert.equal(f.mail.length, 1);
    assert.match(f.mail[0].text, /^Needed: {2}\(no question card on the ticket/m);
  } finally { await f.cleanup(); }
});

test('a failed send does not fail the move; it is logged, kept, and sent once on the next change', async () => {
  const f = await fixture();
  try {
    f.fake.fail = true;
    const moved = await f.ask(f.ticket.id);
    assert.equal(moved.status, 200);
    assert.equal(moved.body.ticket.status, 'needs your input');
    assert.equal(f.store.getTicket(f.ticket.id).status, 'needs your input');
    assert.equal(f.mail.length, 0);
    assert.deepEqual(f.notifier.pending(), [`AL-1@${moved.body.ticket.version}`]);
    assert.ok(f.lines.some((l) => /^hand-over email NOT sent: AL-1 \(needs your input\) to TRACKER_NOTIFY_TO, try 1: the mail service answered 503\./.test(l)));

    // Still failing: the next change tries again, and the write still succeeds.
    assert.equal((await f.call('POST', '/projects/alpha/tickets', { name: 'Other', status: 'queued' })).status, 201);
    assert.ok(f.lines.some((l) => /try 2:/.test(l)));

    f.fake.fail = false;
    await f.call('POST', '/tickets/AL-2/comments', { body: 'any change' });
    assert.equal(f.mail.length, 1);
    assert.equal(f.mail[0].subject, 'Waiting on you: Make the thing');
    assert.deepEqual(f.notifier.pending(), []);
    await f.call('PATCH', '/tickets/AL-2', { priority: 'low' });
    assert.equal(f.mail.length, 1);
  } finally { await f.cleanup(); }
});

test('a kept email is dropped once the ticket has left the operator\'s statuses', async () => {
  const f = await fixture();
  try {
    f.fake.fail = true;
    await f.ask(f.ticket.id);
    f.fake.fail = false;
    await f.call('PATCH', `/tickets/${f.ticket.id}`, { status: 'rework', assignee: null });
    assert.equal(f.mail.length, 0);
    assert.deepEqual(f.notifier.pending(), []);
    assert.ok(f.lines.some((l) => /hand-over email dropped: AL-1 is no longer waiting/.test(l)));
  } finally { await f.cleanup(); }
});

test('writes arriving together never send one hand-over twice', async () => {
  const f = await fixture();
  try {
    f.fake.fail = true;
    await f.ask(f.ticket.id);
    f.fake.fail = false;
    await Promise.all(Array.from({ length: 5 }, (_, i) => f.call('POST', `/tickets/${f.ticket.id}/comments`, { body: `note ${i}` })));
    assert.equal(f.mail.length, 1);
  } finally { await f.cleanup(); }
});

test('no token reaches an email or a log line', async () => {
  const f = await fixture();
  try {
    f.fake.fail = true;
    await f.ask(f.ticket.id);
    f.fake.fail = false;
    await f.ask(f.ticket.id, 'ready to launch');
    const everything = [...f.lines, ...f.mail.map((m) => JSON.stringify(m))].join('\n');
    assert.ok(f.mail.length >= 1);
    for (const token of f.tokens) assert.ok(!everything.includes(token));
  } finally { await f.cleanup(); }
});

test('with no mail service the notifier does nothing, and the server runs without one', async () => {
  const store = openStore(':memory:');
  try {
    const notifier = createNotifier({ store, send: null, to: 'x@example.com', pageUrl: PAGE });
    assert.equal(notifier.enabled, false);
    await notifier.afterWrite({ id: 'AL-1', status: 'needs your input', version: 2 }, ['status']);
    assert.deepEqual(notifier.pending(), []);
    const off = mailSettingsFromEnv({}, { pageUrl: PAGE });
    assert.equal(off.send, null);
    assert.match(off.why, /^RESEND_API_KEY is not in Doppler, so the hand-over email is off/);
  } finally { store.close(); }
});

test('a mail service read after the start (setMail) turns the hand-over email on, once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-notify-late-'));
  const store = openStore(join(dir, 'tracker.db'));
  try {
    const dane = store.createActor({ kind: 'human', name: 'Dane' });
    const loop = store.createActor({ kind: 'machine', name: 'Loop' });
    store.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: dane.id });
    store.updateProject('alpha', { handOverEmail: true });
    const ticket = store.fileTicket({ project: 'alpha', actor: loop.id, name: 'Make the thing', status: 'building' });
    const notifier = createNotifier({ store, send: null, to: null, pageUrl: PAGE });
    assert.equal(notifier.enabled, false);
    const mail = [];
    const send = async (m) => { mail.push(m); };
    assert.equal(notifier.setMail({ send, to: 'dane@example.com', pageUrl: PAGE }), true);
    assert.equal(notifier.enabled, true);
    assert.equal(notifier.setMail({ send: async () => { throw new Error('a second channel'); }, to: 'x@example.com' }), false, 'already on: nothing changes');
    store.changeTicket(ticket.id, { actor: loop.id, status: 'needs your input' });
    const moved = store.getTicket(ticket.id);
    assert.equal(moved.status, 'needs your input');
    await notifier.afterWrite(moved, ['status']);
    await notifier.settled();
    assert.equal(mail.length, 1);
    assert.equal(mail[0].to, 'dane@example.com');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('handOverEmail keeps a ticket name on one line in the subject and encodes the link', () => {
  const email = handOverEmail({
    ticket: { id: 'AL 7', name: 'Two\nlines\r\nBcc: someone@example.com', status: 'ready to launch' },
    projectName: 'Alpha',
    ask: 'say merge',
    pageUrl: 'https://t.example///',
  });
  assert.equal(email.subject, 'Waiting on you: Two lines Bcc: someone@example.com');
  assert.ok(!/[\r\n]/.test(email.subject));
  assert.match(email.text, /^Open it: https:\/\/t\.example\/t\/AL%207$/m);
});

test('newestAsk reads the newest card, in the posted form and the raw @@NEEDED form', () => {
  assert.equal(newestAsk([{ body: CARD }, { body: 'a plain note' }]), 'pick Resend or Postmark');
  assert.equal(newestAsk([{ body: CARD }, { body: '@@ASKED\nx\n@@NEEDED\nsay yes\n' }]), 'say yes');
  assert.equal(newestAsk([{ body: 'nothing here' }]), null);
  assert.equal(cardAsk('no card'), null);
});

test('tabTitle: (N) Tracker while N wait, the page\'s own title otherwise', () => {
  assert.equal(tabTitle(3, 'Waiting on you · Tracker'), '(3) Tracker');
  assert.equal(tabTitle(1, 'Some ticket · Tracker'), '(1) Tracker');
  assert.equal(tabTitle(0, 'Waiting on you · Tracker'), 'Waiting on you · Tracker');
  assert.equal(tabTitle(null, 'Sign in · Tracker'), 'Sign in · Tracker');
});

const KEY = 're_test_0123456789abcdef';

/** A stand-in for fetch: records each call and answers with `answer`. */
function fakeFetch(answer) {
  const calls = [];
  const doFetch = async (url, init) => {
    calls.push({ url, init });
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { calls, doFetch };
}

test('resendSender: one POST to Resend with the key as a bearer and the email as JSON', async () => {
  const { calls, doFetch } = fakeFetch(new Response('{"id":"x"}', { status: 200 }));
  const send = resendSender({ apiKey: KEY, fetch: doFetch });
  await send({ to: 'dane@example.com', subject: 'Waiting on you: X', text: 'body' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.authorization, `Bearer ${KEY}`);
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    from: DEFAULT_FROM, to: ['dane@example.com'], subject: 'Waiting on you: X', text: 'body',
  });
});

test('resendSender: a refusal or no answer throws with the reason, and never with the key', async () => {
  const refused = resendSender({
    apiKey: KEY,
    fetch: fakeFetch(new Response(JSON.stringify({ message: `API key ${KEY} is invalid` }), { status: 401 })).doFetch,
  });
  await assert.rejects(refused({ to: 'a@b', subject: 's', text: 't' }), (err) => {
    assert.match(err.message, /^Resend answered 401: API key \[key\] is invalid$/);
    return true;
  });
  const down = resendSender({ apiKey: KEY, fetch: fakeFetch(new Error('getaddrinfo ENOTFOUND')).doFetch });
  await assert.rejects(down({ to: 'a@b', subject: 's', text: 't' }), /Resend could not be reached: getaddrinfo ENOTFOUND/);
  const bare = resendSender({ apiKey: KEY, fetch: fakeFetch(new Response('oops', { status: 500 })).doFetch });
  await assert.rejects(bare({ to: 'a@b', subject: 's', text: 't' }), /^Error: Resend answered 500$/);
});

test('a Resend refusal through the notifier: the move stands, the log has the reason and no key', async () => {
  const store = openStore(':memory:');
  try {
    const dane = store.createActor({ kind: 'human', name: 'Dane' });
    const loop = store.createActor({ kind: 'machine', name: 'Loop' });
    store.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: dane.id });
    store.updateProject('alpha', { handOverEmail: true });
    const t = store.fileTicket({ project: 'alpha', actor: loop.id, name: 'X', status: 'building' });
    const moved = store.changeTicket(t.id, { actor: loop.id, status: 'needs your input', assignee: dane.id });
    const lines = [];
    const mail = mailSettingsFromEnv(
      { RESEND_API_KEY: KEY, TRACKER_NOTIFY_TO: 'dane@example.com' },
      { pageUrl: PAGE, fetch: fakeFetch(new Response(JSON.stringify({ message: `bad key ${KEY}` }), { status: 403 })).doFetch },
    );
    const notifier = createNotifier({ store, ...mail, log: (l) => lines.push(l) });
    await notifier.afterWrite(moved.ticket, moved.changed);
    assert.equal(store.getTicket(t.id).status, 'needs your input');
    assert.equal(notifier.pending().length, 1);
    assert.match(lines.join('\n'), /NOT sent: AL-1 .*Resend answered 403: bad key \[key\]/);
    assert.ok(!lines.join('\n').includes(KEY));
  } finally { store.close(); }
});

test('mailSettingsFromEnv: the key alone makes a Resend sender (TRACKER_NOTIFY_TO is only the default address); no key, or no address for the link, keeps it off', () => {
  const on = mailSettingsFromEnv({ RESEND_API_KEY: KEY, TRACKER_NOTIFY_TO: 'dane@example.com' }, { pageUrl: PAGE });
  assert.equal(typeof on.send, 'function');
  assert.equal(on.to, 'dane@example.com');
  assert.equal(on.pageUrl, PAGE);
  assert.ok(!JSON.stringify(on).includes(KEY), 'the key stays inside the sender');
  const keyOnly = mailSettingsFromEnv({ RESEND_API_KEY: KEY }, { pageUrl: PAGE });
  assert.equal(typeof keyOnly.send, 'function', 'the key alone builds a sender (SP-488)');
  assert.equal(keyOnly.to, null);
  assert.match(mailSettingsFromEnv({ TRACKER_NOTIFY_TO: 'd@e' }, { pageUrl: PAGE }).why, /^RESEND_API_KEY is not in Doppler/);
  assert.match(mailSettingsFromEnv({ RESEND_API_KEY: KEY, TRACKER_NOTIFY_TO: 'd@e' }).why, /address is unknown/);
});

test('SP-488: a project with the Hand-Over Email switch off (every project, at first) gets no email, and none is kept', async () => {
  const f = await fixture();
  try {
    f.store.updateProject('alpha', { handOverEmail: false });
    const before = f.store.getProject('alpha');
    assert.equal(before.handOverEmail, false);
    assert.equal((await f.ask(f.ticket.id)).status, 200);
    assert.equal((await f.call('PATCH', `/tickets/${f.ticket.id}`, { status: 'ready to launch' })).status, 200);
    assert.equal(f.mail.length, 0, 'no email sent');
    assert.deepEqual(f.notifier.pending(), [], 'nothing kept to send later');
    assert.ok(!f.lines.some((l) => l.startsWith('hand-over email')), f.lines.join('\n'));
    // Switched on: the next hand-over goes, as before.
    f.store.updateProject('alpha', { handOverEmail: true });
    assert.equal((await f.call('PATCH', `/tickets/${f.ticket.id}`, { status: 'building' })).status, 200);
    assert.equal((await f.call('PATCH', `/tickets/${f.ticket.id}`, { status: 'needs your input' })).status, 200);
    assert.equal(f.mail.length, 1);
    assert.equal(f.mail[0].to, 'dane@example.com');
  } finally { await f.cleanup(); }
});

test('SP-488: an email kept after a failed send is dropped, not sent, once the project is switched off', async () => {
  const f = await fixture();
  try {
    f.fake.fail = true;
    await f.ask(f.ticket.id);
    assert.equal(f.notifier.pending().length, 1);
    f.fake.fail = false;
    f.store.updateProject('alpha', { handOverEmail: false });
    await f.call('POST', `/tickets/${f.ticket.id}/comments`, { body: 'any change' });
    assert.equal(f.mail.length, 0);
    assert.deepEqual(f.notifier.pending(), []);
  } finally { await f.cleanup(); }
});

test('SP-488: a switched-on project with no alert email and no TRACKER_NOTIFY_TO gets none, said once; one with an alert email still gets it', async () => {
  const store = openStore(':memory:');
  try {
    const dane = store.createActor({ kind: 'human', name: 'Dane' });
    const loop = store.createActor({ kind: 'machine', name: 'Loop' });
    store.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: dane.id });
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: dane.id, alertEmail: 'beta@example.com' });
    store.updateProject('alpha', { handOverEmail: true });
    store.updateProject('beta', { handOverEmail: true });
    const mail = [];
    const lines = [];
    const notifier = createNotifier({ store, send: async (m) => { mail.push(m); }, to: null, pageUrl: PAGE, log: (l) => lines.push(l) });
    for (const project of ['alpha', 'alpha', 'beta']) {
      const t = store.fileTicket({ project, actor: loop.id, name: `Hand ${project}`, status: 'building' });
      const moved = store.changeTicket(t.id, { actor: loop.id, status: 'needs your input', assignee: dane.id });
      await notifier.afterWrite(moved.ticket, moved.changed);
    }
    assert.deepEqual(mail.map((m) => m.to), ['beta@example.com']);
    assert.deepEqual(notifier.pending(), []);
    const told = lines.filter((l) => /hand-over email: none for project "alpha"/.test(l));
    assert.equal(told.length, 1, lines.join('\n'));
    assert.ok(!lines.join('\n').includes('@'), 'no address in a log line');
  } finally { store.close(); }
});

test('SP-488: handOverEmailLine says once whether the email is on, and for which prefixes, never an address or the key', () => {
  const projects = [{ prefix: 'SP', handOverEmail: true }, { prefix: 'SC', handOverEmail: false }, { prefix: 'WC', handOverEmail: true }];
  const on = mailSettingsFromEnv({ RESEND_API_KEY: KEY, TRACKER_NOTIFY_TO: 'dane@example.com' }, { pageUrl: PAGE });
  assert.equal(handOverEmailLine(on, projects), `hand-over email: on for SP, WC, through Resend, linking to ${PAGE}.`);
  assert.equal(handOverEmailLine(on, projects.map((p) => ({ ...p, handOverEmail: false }))),
    "hand-over email: off for every project (each project's Edit Project page turns it on).");
  const keyOnly = mailSettingsFromEnv({ RESEND_API_KEY: KEY }, { pageUrl: PAGE });
  assert.match(handOverEmailLine(keyOnly, projects), /^hand-over email: on for SP, WC, .* TRACKER_NOTIFY_TO is not in Doppler, so a project with no alert email gets none\.$/);
  assert.equal(handOverEmailLine(mailSettingsFromEnv({}, { pageUrl: PAGE }), projects),
    'hand-over email: off. RESEND_API_KEY is not in Doppler, so the hand-over email is off.');
  for (const line of [handOverEmailLine(on, projects), handOverEmailLine(keyOnly, projects)]) {
    assert.ok(!line.includes('@') && !line.includes(KEY), line);
  }
});

test('mailEnvFromDoppler keeps only the mail names, and a failed read says so without values', async () => {
  const seen = [];
  const run = async (cmd, args) => {
    seen.push([cmd, ...args]);
    return { stdout: JSON.stringify({ CLICKUP_API_TOKEN: 'pk_other', RESEND_API_KEY: KEY, TRACKER_NOTIFY_TO: 'd@e' }) };
  };
  const { env } = await mailEnvFromDoppler({ project: 'proj', config: 'dev', run });
  assert.deepEqual(env, { RESEND_API_KEY: KEY, TRACKER_NOTIFY_TO: 'd@e' });
  assert.deepEqual(seen[0].slice(0, 3), ['doppler', 'secrets', 'download']);
  assert.ok(seen[0].includes('proj') && seen[0].includes('dev'));
  const failed = await mailEnvFromDoppler({
    project: 'proj', config: 'dev', run: async () => { throw Object.assign(new Error('boom'), { code: 'ENOENT' }); },
  });
  assert.deepEqual(failed, { error: 'could not read Doppler proj/dev (ENOENT)' });
});

test('pageUrlOf: the configured trackerUrl, else this machine by name on the port', () => {
  assert.equal(pageUrlOf({ trackerUrl: 'http://mini.local:4180', host: '0.0.0.0', port: 4180 }), 'http://mini.local:4180');
  assert.equal(pageUrlOf({ host: '127.0.0.1', port: 4180 }), 'http://127.0.0.1:4180');
  assert.match(pageUrlOf({ host: '0.0.0.0', port: 4180 }), /^http:\/\/[^/]+:4180$/);
  assert.ok(!pageUrlOf({ host: '0.0.0.0', port: 4180 }).includes('0.0.0.0'));
});

// ---- The hand-over text (SP-114) ------------------------------------------

/** A made-up number in international form. It must never reach a log line. */
const PHONE = '+18015550123';

/**
 * A notifier with both channels, each through its own fake. `fake.mailFail`
 * and `fake.textFail` make one of them throw while true.
 */
async function bothFixture({ phone = PHONE, sendText = null, noMail = false, start = 1_000_000 } = {}) {
  const store = openStore(':memory:');
  const dane = store.createActor({ kind: 'human', name: 'Dane' });
  const loop = store.createActor({ kind: 'machine', name: 'Loop' });
  store.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: dane.id, alertPhone: phone });
  store.updateProject('alpha', { handOverEmail: true });
  const fake = { mailFail: false, textFail: false };
  const mail = [];
  const texts = [];
  const lines = [];
  /** The notifier's clock: `clock.t` moves only when a test moves it. */
  const clock = { t: start };
  const timers = [];
  const notifier = createNotifier({
    store, to: 'dane@example.com', pageUrl: PAGE, log: (l) => lines.push(l), now: () => clock.t,
    setTimer: (fn, ms) => { const h = { fn, at: clock.t + ms }; timers.push(h); timers.sort((x, y) => x.at - y.at); return h; },
    clearTimer: (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); },
    send: async (m) => { if (fake.mailFail) throw new Error('the mail service answered 503'); mail.push(m); },
    sendText: sendText ?? (async (t) => { if (fake.textFail) throw new Error('Messages refused it: not signed in'); texts.push(t); }),
  });
  const file = (name = 'Make the thing') => store.fileTicket({ project: 'alpha', actor: loop.id, name, status: 'building' });
  async function move(id, status, extra = {}) {
    const moved = store.changeTicket(id, { actor: loop.id, status, ...extra });
    await notifier.afterWrite(moved.ticket, moved.changed);
    return moved;
  }
  async function card(id, body = CARD) {
    store.postComment({ ticket: id, author: loop.id, body });
  }
  return { store, dane, loop, fake, mail, texts, lines, clock, timers, notifier, file, move, card };
}

/** 2026-12-22 at the given Mountain hour (MST, UTC-7), in ms. */
const mt = (hour, minute = 0) => Date.UTC(2026, 11, 22, hour + 7, minute);

test('nextDigestAt: every two hours from 8am to 8pm Mountain, the first morning one after 8pm', () => {
  assert.equal(nextDigestAt(mt(7, 59)), mt(8));
  assert.equal(nextDigestAt(mt(8)), mt(10), 'strictly after');
  assert.equal(nextDigestAt(mt(9, 1)), mt(10));
  assert.equal(nextDigestAt(mt(20)), mt(32), '8pm is the last; the next is 8am tomorrow');
  assert.equal(nextDigestAt(mt(23)), mt(32));
  assert.equal(nextDigestAt(Date.UTC(2026, 6, 1, 14, 30)), Date.UTC(2026, 6, 1, 16), 'summer time: 10am MDT is 16:00 UTC');
});

test('digestText: a count, tickets by project, the first ten then "and n more", one link', () => {
  const t = (id) => ({ id, name: `Name\n${id}` });
  assert.equal(digestText({ groups: [{ name: 'Alpha', tickets: [t('AL-1')] }], pageUrl: 'http://x:1/' }),
    ['Waiting on you: 1 ticket', 'Alpha', 'AL-1 Name AL-1', 'http://x:1/mlist'].join('\n'));
  const many = Array.from({ length: 12 }, (_, i) => t(`AL-${i + 1}`));
  const lines = digestText({ groups: [{ name: 'Alpha', tickets: many.slice(0, 8) }, { name: 'Beta', tickets: many.slice(8) }], pageUrl: 'https://p.example' }).split('\n');
  assert.equal(lines[0], 'Waiting on you: 12 tickets');
  assert.equal(lines.filter((l) => /^AL-\d+ /.test(l)).length, 10);
  assert.deepEqual(lines.slice(-2), ['and 2 more', 'https://p.example/mlist']);
});

/** A digest fixture: timers are captured, and a test fires the next one by hand. */
async function digestFixture({ phone = PHONE, start = mt(9) } = {}) {
  const f = await bothFixture({ phone, noMail: true, start });
  f.fire = async () => {
    const due = f.timers.shift();
    assert.ok(due, 'a digest timer is waiting');
    f.clock.t = Math.max(f.clock.t, due.at);
    due.fn();
    await f.notifier.settled();
  };
  return f;
}

test('five hand-overs in an hour send nothing at once and one text at the next digest time, listing all five', async () => {
  const f = await digestFixture();
  const tickets = ['One', 'Two', 'Three', 'Four', 'Five'].map((n) => f.file(n));
  for (const t of tickets) await f.move(t.id, 'needs your input', { assignee: f.dane.id });
  assert.equal(f.texts.length, 0, 'no text before the digest');
  await f.fire();
  assert.equal(f.texts.length, 1);
  assert.equal(f.texts[0].to, PHONE);
  assert.equal(f.texts[0].text, [
    'Waiting on you: 5 tickets', 'Alpha',
    'AL-1 One', 'AL-2 Two', 'AL-3 Three', 'AL-4 Four', 'AL-5 Five',
    'http://tracker.example:8787/mlist',
  ].join('\n'));
  assert.equal(f.clock.t, mt(10), 'the digest fired at 10am Mountain');
  assert.ok(f.lines.includes('hand-over digest sent: 5 ticket(s) to the alert phone.'), f.lines.join('\n'));
  f.store.close();
});

test('a ticket that goes in, out and back in before the digest is listed once', async () => {
  const f = await digestFixture();
  const t = f.file();
  await f.move(t.id, 'needs your input');
  await f.move(t.id, 'rework');
  await f.move(t.id, 'ready to launch');
  await f.fire();
  assert.equal(f.texts.length, 1);
  assert.equal(f.texts[0].text.split('\n').filter((l) => l.startsWith('AL-1 ')).length, 1);
  f.store.close();
});

test('a ticket still waiting from an earlier digest is not listed again; a digest with nothing new sends nothing', async () => {
  const f = await digestFixture();
  const a = f.file('One');
  await f.move(a.id, 'needs your input');
  await f.fire();
  assert.equal(f.texts.length, 1);
  await f.move(a.id, 'ready to launch'); // still waiting, in his other status
  await f.card(a.id);
  assert.deepEqual(f.timers, [], 'nothing new: no digest is even set');
  assert.equal(f.texts.length, 1, 'nothing new: no text');
  const b = f.file('Two');
  await f.move(b.id, 'needs your input');
  await f.fire();
  assert.equal(f.texts.length, 2);
  assert.doesNotMatch(f.texts[1].text, /One/);
  assert.match(f.texts[1].text, /AL-2 Two/);
  // Answered and back again later: a new hand-over, listed again.
  await f.move(a.id, 'queued');
  await f.move(a.id, 'needs your input');
  await f.fire();
  assert.match(f.texts[2].text, /AL-1 One/);
  f.store.close();
});

test('a ticket answered before the digest is not listed', async () => {
  const f = await digestFixture();
  const t = f.file();
  await f.move(t.id, 'needs your input');
  await f.move(t.id, 'queued');
  await f.fire();
  assert.equal(f.texts.length, 0);
  f.store.close();
});

test('a hand-over at 11pm Mountain is listed in the first digest of the morning', async () => {
  const f = await digestFixture({ start: mt(20, 5) });
  const t = f.file();
  await f.move(t.id, 'needs your input');
  assert.equal(f.timers[0].at, mt(32), 'the next digest is 8am tomorrow');
  f.clock.t = mt(23);
  await f.move(f.file('Late').id, 'ready to launch');
  await f.fire();
  assert.equal(f.clock.t, mt(32));
  assert.equal(f.texts.length, 1);
  assert.match(f.texts[0].text, /Waiting on you: 2 tickets/);
  f.store.close();
});

test('more than ten waiting: the first ten, then "and n more", and the rest go in the next digest', async () => {
  const f = await digestFixture();
  for (let i = 1; i <= 12; i += 1) await f.move(f.file(`T${i}`).id, 'needs your input');
  await f.fire();
  assert.match(f.texts[0].text, /\nand 2 more\n/);
  assert.equal(f.texts[0].text.split('\n').filter((l) => /^AL-\d+ /.test(l)).length, 10);
  assert.ok(f.lines.includes('hand-over digest sent: 10 ticket(s) to the alert phone.'));
  await f.fire();
  assert.equal(f.texts.length, 2);
  assert.match(f.texts[1].text, /AL-11 T11/);
  assert.match(f.texts[1].text, /AL-12 T12/);
  f.store.close();
});

test('projects sharing an alert phone share one text, grouped by project name', async () => {
  const f = await digestFixture();
  f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.dane.id, alertPhone: PHONE });
  await f.move(f.file('A one').id, 'needs your input');
  const b = f.store.fileTicket({ project: 'beta', actor: f.loop.id, name: 'B one', status: 'building' });
  const moved = f.store.changeTicket(b.id, { actor: f.loop.id, status: 'needs your input' });
  await f.notifier.afterWrite(moved.ticket, moved.changed);
  await f.fire();
  assert.equal(f.texts.length, 1);
  assert.deepEqual(f.texts[0].text.split('\n').slice(0, 5), ['Waiting on you: 2 tickets', 'Alpha', 'AL-1 A one', 'Beta', 'BE-1 B one']);
  f.store.close();
});

test('a failed digest keeps its tickets, waits a minute on a timer, and sends once', async () => {
  const f = await digestFixture();
  await f.move(f.file().id, 'needs your input');
  f.fake.textFail = true;
  await f.fire();
  assert.equal(f.texts.length, 0);
  assert.deepEqual(f.notifier.pendingTexts(), ['AL-1']);
  assert.ok(f.lines.some((l) => l.startsWith('hand-over digest NOT sent: 1 ticket(s) to the alert phone, try 1: Messages refused it: not signed in. It is tried again in 60 second(s)')), f.lines.join('\n'));
  assert.equal(f.timers[0].at, mt(10) + 60_000, 'the retry comes before the next digest time');
  f.fake.textFail = false;
  await f.fire();
  assert.equal(f.texts.length, 1);
  assert.deepEqual(f.notifier.pendingTexts(), []);
  assert.deepEqual(f.timers, [], 'sent: nothing left, so no timer');
  await f.move(f.file('Next').id, 'needs your input');
  assert.equal(f.timers[0].at, mt(12), 'the next hand-over waits for the schedule');
  f.store.close();
});

test('a failed digest never fails the move, and no phone number reaches a log line', async () => {
  const f = await digestFixture();
  f.fake.textFail = true;
  const moved = await f.move(f.file().id, 'needs your input');
  assert.equal(moved.ticket.status, 'needs your input');
  await f.fire();
  f.fake.textFail = false;
  await f.fire();
  const log = f.lines.join('\n');
  assert.ok(!log.includes(PHONE) && !log.includes('8015550123'), log);
  f.store.close();
});

test('a project with no alert phone gets no digest, said once in the log until it has one', async () => {
  const f = await digestFixture({ phone: null });
  await f.move(f.file('One').id, 'needs your input');
  await f.move(f.file('Two').id, 'needs your input');
  await f.fire();
  assert.equal(f.texts.length, 0);
  assert.deepEqual(f.notifier.pendingTexts(), [], 'nothing kept to retry forever');
  assert.equal(f.lines.filter((l) => l.startsWith('hand-over digest: off for project "alpha"')).length, 1, f.lines.join('\n'));
  f.store.updateProject('alpha', { alertPhone: PHONE });
  await f.move(f.file('Three').id, 'ready to launch');
  await f.fire();
  assert.equal(f.texts.length, 1);
  assert.match(f.texts[0].text, /AL-3 Three/);
  f.store.close();
});

test('after a restart the digest is rebuilt from the tickets now in his statuses', async () => {
  const store = openStore(':memory:');
  const dane = store.createActor({ kind: 'human', name: 'Dane' });
  const loop = store.createActor({ kind: 'machine', name: 'Loop' });
  store.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: dane.id, alertPhone: PHONE });
  store.fileTicket({ project: 'alpha', actor: loop.id, name: 'Waiting one', status: 'needs your input' });
  store.fileTicket({ project: 'alpha', actor: loop.id, name: 'Busy', status: 'building' });
  const texts = [];
  const timers = [];
  const notifier = createNotifier({
    store, pageUrl: PAGE, now: () => mt(9), sendText: async (t) => { texts.push(t); },
    setTimer: (fn, ms) => { const h = { fn, ms }; timers.push(h); return h; }, clearTimer: () => {},
  });
  assert.deepEqual(notifier.pendingTexts(), ['AL-1']);
  assert.equal(timers.at(-1).ms, 60 * 60_000, 'the 10am digest is an hour away');
  timers.at(-1).fn();
  await notifier.settled();
  assert.equal(texts.length, 1);
  assert.match(texts[0].text, /AL-1 Waiting one/);
  notifier.stop();
  store.close();
});

test('a restart does not list a ticket that was already waiting before the last digest time', async () => {
  const store = openStore(':memory:');
  const dane = store.createActor({ kind: 'human', name: 'Dane' });
  const loop = store.createActor({ kind: 'machine', name: 'Loop' });
  store.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: dane.id, alertPhone: PHONE });
  store.fileTicket({ project: 'alpha', actor: loop.id, name: 'Old ask', status: 'needs your input' });
  // The clock is two days after the ticket entered, so the last digest slot is well after it.
  const later = Date.now() + 2 * 24 * 3_600_000;
  const texts = [];
  const timers = [];
  const notifier = createNotifier({
    store, pageUrl: PAGE, now: () => later, sendText: async (t) => { texts.push(t); },
    setTimer: (fn, ms) => { const h = { fn, ms }; timers.push(h); return h; }, clearTimer: () => {},
  });
  assert.deepEqual(notifier.pendingTexts(), [], 'already listed at an earlier digest: not rebuilt');
  assert.equal(timers.length, 0, 'nothing new, so no digest is set');
  notifier.stop();
  store.close();
});

test('previousDigestAt is the last digest hour at or before the time', () => {
  assert.equal(previousDigestAt(mt(10, 30)), mt(10));
  assert.equal(previousDigestAt(mt(9)), mt(8));
  assert.equal(previousDigestAt(mt(22)), mt(20));
});

test('a failed email never stops the digest, and the digest never sends an email', async () => {
  const f = await digestFixture();
  f.fake.mailFail = true;
  await f.move(f.file().id, 'needs your input');
  assert.equal(f.notifier.pending().length, 1);
  await f.fire();
  assert.equal(f.texts.length, 1);
  assert.equal(f.mail.length, 0);
  f.store.close();
});

test('with texts on and the email off, the notifier still digests', async () => {
  const store = openStore(':memory:');
  const dane = store.createActor({ kind: 'human', name: 'Dane' });
  store.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: dane.id, alertPhone: PHONE });
  const notifier = createNotifier({ store, send: null, pageUrl: PAGE, sendText: async () => {} });
  assert.equal(notifier.enabled, true);
  notifier.stop();
  store.close();
});

test('an ALARM: post is still texted at once, never waiting for a digest', async () => {
  const f = await digestFixture();
  await f.move(f.file().id, 'needs your input');
  assert.equal(f.texts.length, 0);
  // The alarm channel's own tests (below) cover its rules; here only that the digest does not hold it.
  assert.deepEqual(f.notifier.pendingAlarms(), []);
  f.store.close();
});

test('handOverText: two lines only, the name kept on one line, the link encoded', () => {
  const text = handOverText({ ticket: { id: 'AL 1', name: 'Two\nlines', status: 'ready to launch', project: 'al pha' }, ask: 'word '.repeat(200), pageUrl: 'http://x:1/' });
  const [first, phone, ...rest] = text.split('\n');
  assert.equal(first, 'Waiting on you: AL 1 Two lines');
  assert.equal(phone, 'http://x:1/mlist?ticket=AL+1');
  assert.equal(new URL(phone).searchParams.get('ticket'), 'AL 1', 'the phone page reads the id back as it was');
  assert.deepEqual(rest, []);
  assert.doesNotMatch(text, /Status:|Needed:|\/list\/|\/t\//);
});

test('handOverText: exactly the two lines the ticket promises', () => {
  const text = handOverText({ ticket: { id: 'SP-437', name: 'Add a link', status: 'needs your input', project: 'spirality' }, ask: 'Pick one', pageUrl: 'https://spirality.alphire.agency' });
  assert.deepEqual(text.split('\n'), [
    'Waiting on you: SP-437 Add a link',
    'https://spirality.alphire.agency/mlist?ticket=SP-437',
  ]);
  assert.doesNotMatch(text, /mac-mini\.local|127\.0\.0\.1/);
  assert.equal(handOverText({ ticket: { id: 'A&B', name: 'n', status: 'needs your input' }, pageUrl: 'http://x' }).split('\n')[1], 'http://x/mlist?ticket=A%26B');
});

/** A ticket name built to break out of an AppleScript string, were it ever pasted into one. */
const HOSTILE = 'Fix "quotes"; do shell script "touch /tmp/pwned"; "';

test('osascriptArgs: the script is fixed, and the number and text come after it as plain arguments', () => {
  const text = handOverText({ ticket: { id: 'AL-1', name: HOSTILE, status: 'needs your input' }, ask: HOSTILE, pageUrl: PAGE });
  const args = osascriptArgs({ to: PHONE, text });
  const script = SEND_SCRIPT.flatMap((line) => ['-e', line]);
  assert.deepEqual(args.slice(0, script.length), script, 'the script is the same whatever the ticket says');
  assert.deepEqual(args.slice(script.length), [PHONE, text]);
  assert.ok(!SEND_SCRIPT.join('\n').includes('do shell script'));
  assert.ok(SEND_SCRIPT[0] === 'on run argv');
});

test('imessageSender: runs osascript with the fixed script, the values as arguments, and a time limit', async () => {
  const calls = [];
  const sendText = imessageSender({ run: async (file, args, opts) => { calls.push({ file, args, opts }); return { stdout: '' }; }, timeoutMs: 5000 });
  await sendText({ to: PHONE, text: HOSTILE });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, 'osascript');
  assert.deepEqual(calls[0].args, osascriptArgs({ to: PHONE, text: HOSTILE }));
  assert.equal(calls[0].opts.timeout, 5000);
});

test('imessageSender: a refusal, a timeout or no osascript throws a reason with no phone number in it', async () => {
  const refuse = imessageSender({ run: async () => { const e = new Error('Command failed'); e.code = 1; e.stderr = `execution error: Messages got an error: Can't get participant "${PHONE}". (-1728)\n`; throw e; } });
  await assert.rejects(refuse({ to: PHONE, text: 'x' }), (err) => {
    assert.match(err.message, /^Messages refused it: execution error: .*\[phone\]/);
    assert.ok(!err.message.includes(PHONE));
    return true;
  });
  const slow = imessageSender({ run: async () => { const e = new Error('Command failed'); e.killed = true; e.signal = 'SIGKILL'; throw e; }, timeoutMs: 30_000 });
  await assert.rejects(slow({ to: PHONE, text: 'x' }), /did not answer within 30 seconds .*allow control of Messages/);
  // No stderr: execFile's own message repeats the whole command line, text and number included; none of it is used.
  const quiet = imessageSender({ run: async () => { const e = new Error(`Command failed: osascript -e on run argv ${PHONE} Secret ticket text`); e.code = 1; e.stderr = ''; throw e; } });
  await assert.rejects(quiet({ to: PHONE, text: 'Secret ticket text' }), (err) => {
    assert.equal(err.message, 'Messages refused it: osascript exited 1');
    return true;
  });
  const none = imessageSender({ run: async () => { const e = new Error('spawn osascript ENOENT'); e.code = 'ENOENT'; throw e; } });
  await assert.rejects(none({ to: PHONE, text: 'x' }), /osascript is not on this machine/);
});

test('real osascript (Macs only): a hostile ticket name comes back as plain text, and nothing runs', { skip: !existsSync('/usr/bin/osascript') && 'no osascript on this machine' }, async () => {
  // The same argv route as SEND_SCRIPT, with a script that hands the values back instead of sending.
  const echo = ['on run argv', 'return (item 1 of argv) & "|" & (item 2 of argv)', 'end run'];
  const marker = join(tmpdir(), `sp114-injected-${process.pid}`);
  const hostile = `Fix "quotes"; do shell script "touch ${marker}"; "`;
  const { stdout } = await promisify(execFile)('/usr/bin/osascript', osascriptArgs({ to: PHONE, text: hostile }, echo), { timeout: 20_000 });
  assert.equal(stdout.replace(/\n$/, ''), `${PHONE}|${hostile}`);
  assert.equal(existsSync(marker), false, 'the ticket name ran as AppleScript');
});

test('textSettings: off on a machine that is not a Mac or has no osascript; on otherwise', () => {
  const linux = textSettings({ platform: 'linux', exists: () => true, run: async () => {} });
  assert.equal(linux.sendText, null);
  assert.match(linux.why, /not a Mac \(linux\)/);
  const bare = textSettings({ platform: 'darwin', exists: () => false, run: async () => {} });
  assert.equal(bare.sendText, null);
  assert.match(bare.why, /osascript is not on this machine/);
  const mac = textSettings({ platform: 'darwin', exists: () => true, run: async () => {} });
  assert.equal(typeof mac.sendText, 'function');
});

// ── Every text links only to the phone page (SP-835) ──

const PUBLIC = 'https://spirality.alphire.agency';

/** What reaches Messages when `text` goes through the real sender, with `run` standing in for osascript. */
async function reachesMessages(text, logs = []) {
  const calls = [];
  const { sendText } = textSettings({ platform: 'darwin', exists: () => true, run: async (file, args) => { calls.push(args); return { stdout: '' }; }, pageUrl: `${PUBLIC}/`, log: (l) => logs.push(l) });
  await sendText({ to: PHONE, text });
  assert.equal(calls.length, 1);
  return calls[0][calls[0].length - 1];
}

test('textSettings: a text holding any other address reaches Messages with only /mlist links, and at least one', async () => {
  for (const link of [`${PUBLIC}/`, `${PUBLIC}/list/x`, `${PUBLIC}/t/SP-1`, `${PUBLIC}/settings`, 'http://mac-mini.local:4180/tickets/SP-1', 'https://github.com/o/r/pull/1']) {
    const logs = [];
    const sent = await reachesMessages(`Hello there\nSee ${link} now.`, logs);
    const links = sent.match(/https?:\/\/\S+/g) ?? [];
    assert.ok(links.length >= 1, `no link left for ${link}: ${sent}`);
    for (const l of links) assert.equal(new URL(l).pathname, '/mlist', `${link} became ${sent}`);
    assert.equal(links.includes(link), false);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].includes(PHONE), false);
    assert.equal(logs[0].includes('Hello'), false);
  }
});

test('textSettings: /mlist links pass unchanged and say nothing; a look-alike path does not pass', async () => {
  for (const text of [`Go\n${PUBLIC}/mlist`, `Go\n${PUBLIC}/mlist?ticket=SP-1`]) {
    const logs = [];
    assert.equal(await reachesMessages(text, logs), text);
    assert.deepEqual(logs, []);
  }
  const sent = await reachesMessages(`Go\n${PUBLIC}/list/mlist`);
  assert.equal(sent, `Go\n${PUBLIC}/mlist`);
});

test('textSettings: /mlist/ with an extra slash, another host and the Mini address are not the phone page', async () => {
  for (const link of [`${PUBLIC}/mlist/`, 'https://evil.com/mlist', 'http://127.0.0.1:4180/mlist', 'http://mac-mini.local:4180/mlist']) {
    const sent = await reachesMessages(`Go\n${link}`);
    assert.equal(sent, `Go\n${PUBLIC}/mlist`, `${link} became ${sent}`);
  }
});

test('textSettings: an address with no http:// in front is taken out too, but file names and ticket ids stay', async () => {
  for (const bare of ['spirality.alphire.agency/list/x', 'www.github.com/x', 'mac-mini.local:4180/t/SP-1', 'www.example.org']) {
    const sent = await reachesMessages(`Look at ${bare} and notify.mjs for SP-12`);
    assert.equal(sent, `Look at and notify.mjs for SP-12\n${PUBLIC}/mlist`, `${bare} became ${sent}`);
  }
});

test('textSettings: a bare host with a path or a port is taken out', async () => {
  for (const bare of ['github.com/o/r/pull/1', '127.0.0.1:4180/t/SP-1', 'localhost:4180/x', 'mac-mini:4180/t/SP-1', 'mac-mini.local/t/SP-1']) {
    const logs = [];
    const sent = await reachesMessages(`Look at ${bare} now`, logs);
    assert.equal(sent, `Look at now\n${PUBLIC}/mlist`, `${bare} became ${sent}`);
    assert.equal(logs.length, 1);
  }
});

test('textSettings: file names and repository paths stay exactly as written, with no log line', async () => {
  for (const words of ['Stop .claude/settings.local.json from reaching a commit', 'Load .env.local before the preview starts', 'Edit tracker/notify.mjs and docs/PLAN.md at 10:30']) {
    const logs = [];
    const text = `${words}\n${PUBLIC}/mlist`;
    assert.equal(await reachesMessages(text, logs), text);
    assert.deepEqual(logs, []);
  }
});

test('textSettings: a bare .local name, a port after a plain word, and file-name pairs stay exactly as written', async () => {
  for (const words of ['Alarm on Spirality from mac-mini.local', 'Open mac-mini.local.', 'relay exit:127 status:500', 'crash at notify.mjs:857 now', 'CLAUDE.md/DOCTRINE.md differ', 'Fix Node.js/Bash check']) {
    const logs = [];
    const text = `${words}\n${PUBLIC}/mlist`;
    assert.equal(await reachesMessages(text, logs), text, words);
    assert.deepEqual(logs, [], words);
  }
});

test('textSettings: an alarm text built by alarmText from a mac-mini.local post arrives exactly as built', async () => {
  const text = trackerBus.alarmText({ projectName: 'Spirality', text: '**From mac-mini.local** · 8:45 PM\nwatchdog tripped', pageUrl: PUBLIC });
  const logs = [];
  assert.equal(await reachesMessages(text, logs), text);
  assert.deepEqual(logs, []);
});

test('textSettings: a text with nothing to take out keeps its spacing and logs nothing; a missing link added logs once', async () => {
  const logs = [];
  const text = `Two  spaces  here\n\n${PUBLIC}/mlist`;
  assert.equal(await reachesMessages(text, logs), text);
  assert.deepEqual(logs, []);
  assert.equal(phonePageLinksOnly('Two  spaces', PUBLIC).changed, true);
});

test('phonePageLinksOnly: an address with no phone link left gets one; no public address means none is added', () => {
  assert.deepEqual(phonePageLinksOnly('no links here', PUBLIC), { text: `no links here\n${PUBLIC}/mlist`, changed: true });
  assert.equal(phonePageLinksOnly(`x ${PUBLIC}/t/SP-1`, null).text, 'x');
});

test('textSettings: a fault in the check is logged and thrown, and nothing is sent', async () => {
  const logs = [];
  const calls = [];
  const { sendText } = textSettings({ platform: 'darwin', exists: () => true, run: async () => { calls.push(1); }, pageUrl: PUBLIC, log: (l) => logs.push(l) });
  await assert.rejects(() => sendText({ to: PHONE, text: { toString() { throw new Error('boom'); } } }), /link check/);
  assert.equal(calls.length, 0);
  assert.match(logs[0], /NOT sent/);
});

// ── The bus alarm text (SP-163, Dane's choice D: a text for alarms only) ──

/**
 * A bus project with a "Team chat" ticket, as bus-post leaves it, and a
 * server whose notifier texts through a fake. `post(text)` is what the door
 * sends: the "**From <machine>** · <time>" header, then the message.
 */
async function busFixture({ phone = PHONE, stamp = false } = {}) {
  const { stampMachineComment } = await import('../scripts/lib/machineComment.mjs');
  const store = openStore(':memory:');
  const dane = store.createActor({ kind: 'human', name: 'Dane' });
  const loop = store.createActor({ kind: 'machine', name: 'Loop' });
  const loopToken = store.issueToken(loop.id);
  store.createProject({ slug: 'sc-bus', name: 'StarCaster Bus', prefix: 'SB', operator: dane.id, alertPhone: phone });
  const chat = store.fileTicket({ project: 'sc-bus', actor: loop.id, name: 'Team chat', status: 'live' });
  const other = store.fileTicket({ project: 'sc-bus', actor: loop.id, name: 'A steward question', status: 'queued' });
  const fake = { textFail: false };
  const texts = [];
  const lines = [];
  const clock = { t: 1_000_000 };
  /** The retry timers the alarm channel set, fired by hand: `{ fn, ms, cleared }`. */
  const timers = [];
  const notifier = createNotifier({
    store, pageUrl: PAGE, log: (l) => lines.push(l), now: () => clock.t,
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimer: (t) => { t.cleared = true; },
    sendText: async (t) => { if (fake.textFail) throw new Error('Messages refused it: not signed in'); texts.push(t); },
  });
  const server = await startServer({ store, port: 0, log: () => {}, notifier });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function post(text, { on = chat.id, from = 'mini' } = {}) {
    const res = await fetch(`${base}/tickets/${on}/comments`, {
      method: 'POST',
      headers: { authorization: `Bearer ${loopToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ body: (stamp ? stampMachineComment : String)(`**From ${from}** · 11/9/2026, 10:15 AM MT\n\n${text}`) }),
    });
    await notifier.settled();
    return { status: res.status, body: await res.json() };
  }
  async function cleanup() {
    await new Promise((r) => server.close(r));
    store.close();
  }
  return { store, chat, other, fake, texts, lines, clock, timers, notifier, post, cleanup };
}

test('an ALARM: post on Team chat sends one text to the bus project\'s alert phone: the bus, the machine, the alarm, the link', async () => {
  const f = await busFixture();
  const r = await f.post('ALARM: the heartbeat stopped at 09:10');
  assert.equal(r.status, 201);
  assert.equal(f.texts.length, 1);
  assert.equal(f.texts[0].to, PHONE);
  assert.equal(f.texts[0].text, [
    'Alarm on StarCaster Bus from mini',
    'ALARM: the heartbeat stopped at 09:10',
    'http://tracker.example:8787/mlist',
  ].join('\n'));
  assert.ok(f.lines.includes(`bus alarm text sent: comment ${r.body.id} on SB-1 to the project's alert phone.`), f.lines.join('\n'));
  await f.cleanup();
});

test('a routine post, an alarm on another ticket, and a post that only mentions ALARM: send no text', async () => {
  const f = await busFixture();
  await f.post('weekly report: 12 merged');
  await f.post('the job said ALARM: earlier, now fine');
  await f.post('ALARM: on a steward question, not the bus', { on: f.other.id });
  assert.equal(f.texts.length, 0);
  assert.deepEqual(f.notifier.pendingAlarms(), []);
  await f.post('alarm: lower case still counts');
  assert.equal(f.texts.length, 1);
  await f.cleanup();
});

test('a failed alarm text never fails the post; it is kept, waits a minute, and is sent once', async () => {
  const f = await busFixture();
  f.fake.textFail = true;
  const r = await f.post('ALARM: queue STALLED');
  assert.equal(r.status, 201, 'the post stands');
  assert.equal(f.texts.length, 0);
  assert.deepEqual(f.notifier.pendingAlarms(), [String(r.body.id)]);
  assert.ok(f.lines.some((l) => l.startsWith(`bus alarm text NOT sent: comment ${r.body.id} on SB-1`) && l.includes('Messages refused it')), f.lines.join('\n'));
  f.fake.textFail = false;
  await f.notifier.afterWrite(null, []);
  assert.equal(f.texts.length, 0, 'not inside the minute');
  f.clock.t += 60_000;
  await f.notifier.afterWrite(null, []);
  assert.equal(f.texts.length, 1);
  await f.notifier.afterWrite(null, []);
  assert.equal(f.texts.length, 1, 'never twice');
  assert.ok(!f.lines.join('\n').includes(PHONE), 'no phone number in the log');
  await f.cleanup();
});

test('a bus project with no alert phone gets no alarm text, said once in the log, nothing kept', async () => {
  const f = await busFixture({ phone: null });
  await f.post('ALARM: one');
  await f.post('ALARM: two');
  assert.equal(f.texts.length, 0);
  assert.deepEqual(f.notifier.pendingAlarms(), []);
  assert.equal(f.lines.filter((l) => l.startsWith('bus alarm text: off for project "sc-bus"')).length, 1, f.lines.join('\n'));
  f.store.updateProject('sc-bus', { alertPhone: PHONE });
  await f.post('ALARM: three');
  assert.equal(f.texts.length, 1);
  await f.cleanup();
});

test('with texts off, an alarm post sends nothing and the post still stands', async () => {
  const store = openStore(':memory:');
  const loop = store.createActor({ kind: 'machine', name: 'Loop' });
  store.createProject({ slug: 'sc-bus', name: 'Bus', prefix: 'SB', alertPhone: PHONE });
  const chat = store.fileTicket({ project: 'sc-bus', actor: loop.id, name: 'Team chat', status: 'live' });
  const mail = [];
  const notifier = createNotifier({ store, send: async (m) => { mail.push(m); }, to: 'd@example.com', pageUrl: PAGE });
  const c = store.postComment({ ticket: chat.id, author: loop.id, body: 'ALARM: x' });
  await notifier.afterWrite(null, [], { comment: c, on: chat });
  assert.equal(mail.length, 0, 'Dane chose no alarm email');
  assert.deepEqual(notifier.pendingAlarms(), []);
  store.close();
});

test('a stamped alarm post (as bus-post really sends it) is texted without the "[machine]" line', async () => {
  const f = await busFixture({ stamp: true });
  const r = await f.post('ALARM: heartbeat stopped', { from: 'mac-mini' });
  assert.match(f.store.listComments(f.chat.id).at(-1).body, /\[machine\]/, 'the stored post carries the stamp');
  assert.equal(r.status, 201);
  assert.equal(f.texts.length, 1);
  assert.equal(f.texts[0].text, 'Alarm on StarCaster Bus from mac-mini\nALARM: heartbeat stopped\nhttp://tracker.example:8787/mlist');
  assert.doesNotMatch(f.texts[0].text, /\[machine\]/);
  await f.cleanup();
});

test('a failed alarm text is tried again on a timer when it falls due, with no other write needed', async () => {
  const f = await busFixture();
  f.fake.textFail = true;
  await f.post('ALARM: queue STALLED');
  assert.equal(f.timers.length, 1, 'one retry timer');
  assert.equal(f.timers[0].ms, 60_000, 'set for the one-minute wait');
  assert.ok(f.lines.some((l) => l.includes('tried again in 60 second(s)')), f.lines.join('\n'));
  f.fake.textFail = false;
  f.clock.t += 60_000;
  f.timers[0].fn();
  await f.notifier.settled();
  assert.equal(f.texts.length, 1, 'sent by the timer alone');
  assert.deepEqual(f.notifier.pendingAlarms(), []);
  await f.cleanup();
});

test('a retry that fails again sets the next, doubled timer; a sooner write sends it and the late timer sends nothing twice', async () => {
  const f = await busFixture();
  f.fake.textFail = true;
  await f.post('ALARM: one');
  f.clock.t += 60_000;
  f.timers[0].fn();
  await f.notifier.settled();
  assert.equal(f.timers.length, 2);
  assert.equal(f.timers[1].ms, 120_000, 'doubled');
  f.fake.textFail = false;
  f.clock.t += 120_000;
  await f.notifier.afterWrite(null, []);
  assert.equal(f.texts.length, 1, 'the write got there first');
  f.timers[1].fn();
  await f.notifier.settled();
  assert.equal(f.texts.length, 1, 'never twice');
  await f.cleanup();
});

test('a retry timer that fires a moment early sets itself again rather than leaving the alarm for the next write', async () => {
  const f = await busFixture();
  f.fake.textFail = true;
  await f.post('ALARM: early');
  f.fake.textFail = false;
  f.clock.t += 59_000;
  f.timers[0].fn();
  await f.notifier.settled();
  assert.equal(f.texts.length, 0, 'not due yet');
  assert.equal(f.timers.length, 2, 'a new timer for the rest of the minute');
  assert.equal(f.timers[1].ms, 1_000);
  f.clock.t += 1_000;
  f.timers[1].fn();
  await f.notifier.settled();
  assert.equal(f.texts.length, 1);
  await f.cleanup();
});

// ── A repeating machine alarm texts once, then is held for six hours (SP-678) ──

test('the same alarm 10 minutes later is held, with one log line; the bus keeps both', async () => {
  const f = await busFixture();
  await f.post('ALARM: mini: disk 91% free 8.2 GB');
  f.clock.t += 10 * 60_000;
  const r = await f.post('ALARM: mini: disk 92% free 7.9 GB');
  assert.equal(f.texts.length, 1);
  assert.equal(f.lines.filter((l) => l.startsWith(`bus alarm text held: comment ${r.body.id} on SB-1, the same alarm was texted at `)).length, 1, f.lines.join('\n'));
  await f.cleanup();
});

test('the same alarm 6 hours and 1 minute later texts again', async () => {
  const f = await busFixture();
  await f.post('ALARM: mini: disk 91% free 8.2 GB');
  f.clock.t += 6 * 60 * 60_000 + 60_000;
  await f.post('ALARM: mini: disk 90% free 8.0 GB');
  assert.equal(f.texts.length, 2);
  await f.cleanup();
});

test('an alarm with a different first line texts at once', async () => {
  const f = await busFixture();
  await f.post('ALARM: mini: loop-build FAILED');
  f.clock.t += 5_000;
  await f.post('ALARM: mini: loop-review FAILED');
  assert.equal(f.texts.length, 2);
  await f.cleanup();
});

test('a production SQL alarm texts every time', async () => {
  const f = await busFixture();
  await f.post('ALARM: sc: SQL waiting for you: 2 files not run on production');
  f.clock.t += 60_000;
  await f.post('ALARM: sc: SQL waiting for you: 2 files not run on production');
  assert.equal(f.texts.length, 2);
  await f.cleanup();
});

test('a held alarm is never retried later as if it had failed', async () => {
  const f = await busFixture();
  await f.post('ALARM: mini: stale checkout 3');
  f.clock.t += 60_000;
  const r = await f.post('ALARM: mini: stale checkout 4');
  assert.equal(f.texts.length, 1);
  await f.notifier.kick?.();
  f.clock.t += 2 * 60_000;
  await f.post('a routine post');
  assert.equal(f.texts.length, 1);
  assert.equal(f.lines.filter((l) => l.includes(`comment ${r.body.id}`)).length, 1, f.lines.join('\n'));
  await f.cleanup();
});
