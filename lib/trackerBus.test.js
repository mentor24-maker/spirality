'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const bus = require('./trackerBus.js');
const { FALLBACK_TASK_NAME } = require('./busFallback.js');

const comment = (id, at, authorId, text, username = `actor ${authorId}`) => ({
  id: String(id), date: at, user: { id: authorId, username }, comment_text: text,
});

test('every bus use has a tracker equivalent, and docs/TRACKER_MVP.md prints the same table (SP-24)', () => {
  assert.ok(bus.BUS_USES.length >= 10, 'every StarCaster bus use is listed');
  const doc = readFileSync(join(__dirname, '..', 'docs', 'TRACKER_MVP.md'), 'utf8');
  for (const u of bus.BUS_USES) {
    assert.ok(u.use.trim() && u.tracker.trim(), `a use with no equivalent: ${JSON.stringify(u)}`);
    assert.ok(doc.includes(`| ${u.use} | ${u.tracker} |`), `docs/TRACKER_MVP.md lacks the row for: ${u.use.slice(0, 60)}`);
  }
  const rows = doc.split('\n').filter((l) => /^\| .* \| .* \|$/.test(l));
  const section = doc.slice(doc.indexOf('## The bus'), doc.indexOf('## Decisions'));
  const sectionRows = section.split('\n').filter((l) => rows.includes(l)).slice(1);
  assert.equal(sectionRows.length, bus.BUS_USES.length, 'the doc has a bus row that BUS_USES does not');
});

test('pickTeamChat finds the Team chat ticket under its old name too, oldest first, and null when none', () => {
  assert.equal(bus.pickTeamChat([]), null);
  assert.equal(bus.pickTeamChat([{ id: 'B-1', name: 'Something else', date_created: '1' }]), null);
  const picked = bus.pickTeamChat([
    { id: 'B-3', name: FALLBACK_TASK_NAME, date_created: '300' },
    { id: 'B-2', name: 'undelivered alarms', date_created: '200' },
    { id: 'B-4', name: ' team chat ', date_created: '400' },
  ]);
  assert.equal(picked.id, 'B-2');
  assert.equal(bus.pickTeamChat(null), null);
});

test('renderBusPost keeps the message verbatim under who and when, and refuses an empty one', () => {
  assert.equal(bus.renderBusPost({ text: '  \n ', node: 'mini' }), null);
  assert.equal(
    bus.renderBusPost({ text: 'heartbeat stopped\n\nsecond line', node: 'mini', at: '2026-11-09T16:00:00Z' }),
    '**From mini** · 2026-11-09T16:00:00Z\n\nheartbeat stopped\n\nsecond line',
  );
  assert.match(bus.renderBusPost({ text: 'x' }), /^\*\*From an unnamed machine\*\*\n\nx$/);
});

test('busMessages reads every bus ticket oldest first, marks the operator by actor id, and filters by --operator and --since', () => {
  const tickets = [
    { id: 'B-1', name: 'Team chat', comments: [comment(2, 3000, 7, 'machine report'), comment(1, 1000, 1, 'pause the merges', 'Dane')] },
    { id: 'B-2', name: 'A steward question', comments: [comment(3, 2000, 1, 'yes, go\nmore', 'Dane')] },
  ];
  const all = bus.busMessages(tickets, { operatorId: 1 });
  assert.deepEqual(all.map((m) => [m.ticket, m.at, m.byOperator]), [['B-1', 1000, true], ['B-2', 2000, true], ['B-1', 3000, false]]);
  const his = bus.busMessages(tickets, { operatorId: '1', operatorOnly: true });
  assert.deepEqual(his.map((m) => m.text), ['pause the merges', 'yes, go\nmore']);
  const after = bus.busMessages(tickets, { operatorId: 1, since: 1000 });
  assert.deepEqual(after.map((m) => m.at), [2000, 3000], 'since drops what is at or before it');
  assert.deepEqual(bus.busMessages(tickets, { operatorOnly: true }), [], 'no operator id: nothing is his');
  assert.equal(bus.busLine(after[0]), '1970-01-01T00:00:02.000Z\tB-2\toperator\tDane\tyes, go');
  const posted = { ...after[1], text: bus.renderBusPost({ text: 'heartbeat stopped', node: 'mini', at: 'now' }) };
  assert.match(bus.busLine(posted), /\tmachine\tactor 7\theartbeat stopped$/, 'the line is the message, not its From header');
});

test('parseSince reads an ISO time or milliseconds, and a typo is an error, never "everything"', () => {
  assert.equal(bus.parseSince(null), null);
  assert.equal(bus.parseSince(''), null);
  assert.equal(bus.parseSince('1700000000000'), 1700000000000);
  assert.equal(bus.parseSince('2026-11-09T16:00:00Z'), Date.parse('2026-11-09T16:00:00Z'));
  assert.match(bus.parseSince('yesterday').error, /--since/);
});

test('the Team chat ticket sits in a status no loop claims from', () => {
  assert.equal(bus.TEAM_CHAT_STATUS.toLowerCase(), 'live');
  assert.match(bus.renderTeamChatSeed(), /Do not build this/);
});

test('a post header shows Mountain time, never UTC (CLAUDE.md), and the steward-question rows say task THEN ask', () => {
  // 16:15 UTC on 11/9/2026 is 9:15 AM MST.
  assert.equal(bus.mountainTime(Date.parse('2026-11-09T16:15:00Z')), '11/9/2026, 9:15 AM MT');
  // In summer it is MDT, still "MT": 18:00 UTC on 7/4/2026 is noon.
  assert.equal(bus.mountainTime(Date.parse('2026-07-04T18:00:00Z')), '7/4/2026, 12:00 PM MT');
  assert.equal(bus.mountainTime('not a time'), '');
  const header = bus.renderBusPost({ text: 'x', node: 'mini', at: bus.mountainTime(Date.parse('2026-11-09T16:15:00Z')) }).split('\n')[0];
  assert.equal(header, '**From mini** · 11/9/2026, 9:15 AM MT');
  assert.doesNotMatch(header, /Z\b|T\d\d:/, 'no ISO time in what the operator reads');
  const question = bus.BUS_USES.find((u) => /steward filing a question/.test(u.use));
  assert.match(question.tracker, /task --list <busProject>/);
  assert.match(question.tracker, /ask --task <id> --status "Needs your input"/, 'task alone leaves the question in Queued, off the Waiting on You list');
  const waiting = bus.BUS_USES.find((u) => /`waiting` sweeping/.test(u.use));
  assert.match(waiting.tracker, /through `ask`/);
});

test('the alarm rule (SP-163): a message starting ALARM:, below the From header, any capitals; nothing else', () => {
  const posted = (text) => bus.renderBusPost({ text, node: 'mini', at: '11/9/2026, 10:15 AM MT' });
  assert.equal(bus.isAlarmPost(posted('ALARM: the heartbeat stopped')), true);
  assert.equal(bus.isAlarmPost(posted('alarm: lower case')), true);
  assert.equal(bus.isAlarmPost('ALARM: with no header'), true);
  assert.equal(bus.isAlarmPost(posted('weekly report: 12 merged')), false);
  assert.equal(bus.isAlarmPost(posted('it said ALARM: earlier')), false);
  assert.equal(bus.isAlarmPost(posted('ALARM without the colon')), false);
  assert.equal(bus.isAlarmPost(''), false);
  assert.equal(bus.postMessage(posted('line one\nline two')), 'line one\nline two');
  assert.equal(bus.postSender(posted('x')), 'mini');
  assert.equal(bus.postSender('no header'), null);
});

test('alarmText: the bus, the machine, the alarm on one line cut to about 300 characters, the link', () => {
  const text = bus.renderBusPost({ text: `ALARM: ${'x'.repeat(400)}\nsecond line`, node: 'mini', at: 'now' });
  const out = bus.alarmText({ projectName: 'StarCaster\nBus', text, pageUrl: 'http://t.example/' }).split('\n');
  assert.equal(out.length, 3);
  assert.equal(out[0], 'Alarm on StarCaster Bus from mini');
  assert.equal(out[1].length, bus.ALARM_TEXT_LIMIT);
  assert.ok(out[1].startsWith('ALARM: x') && out[1].endsWith('…'));
  assert.equal(out[2], 'http://t.example/mlist', 'an alarm about no ticket links to the phone page front');
  assert.equal(bus.alarmText({ projectName: 'B', text: 'ALARM: no header', pageUrl: 'http://t' }).split('\n')[0], 'Alarm on B');
});

test('alarmText: a quiet-ticket alarm sends one link, to that ticket on the phone page', () => {
  const text = bus.renderBusPost({ text: 'ALARM: PIC-11 "x" has been quiet for 2 hours in In review.\nHeld by: lane.\nhttp://mac-mini.local:4180/t/PIC-11\nNext step: run the why-stuck skill on PIC-11.', node: 'mini', at: 'now' });
  const out = bus.alarmText({ projectName: 'Pics', text, pageUrl: 'https://spirality.alphire.agency/' }).split('\n');
  assert.equal(out.length, 3);
  assert.ok(!out[1].includes('mac-mini.local'), 'the home-only link is out of the words');
  assert.ok(out[1].includes('Next step: run the why-stuck skill on PIC-11.'));
  assert.equal(out[2], 'https://spirality.alphire.agency/mlist?ticket=PIC-11');
});

test('alarmText (SP-806): every real alarm wording carries exactly one phone-page link', () => {
  const { renderChurnPost } = require('./claimChurn.js');
  const { renderQuietPost } = require('./quietTicket.js');
  const PAGE = 'https://spirality.alphire.agency/';
  const link = (words) => {
    const out = bus.alarmText({ projectName: 'P', text: bus.renderBusPost({ text: words, node: 'mini', at: 'now' }), pageUrl: PAGE }).split('\n');
    assert.equal(out.length, 3, out.join('|'));
    assert.doesNotMatch(out.join('\n'), /\/list\/|mac-mini\.local/);
    assert.equal(out.filter((l) => /https?:\/\//.test(l)).length, 1);
    return out[2];
  };
  const ticket = (id) => `https://spirality.alphire.agency/mlist?ticket=${id}`;
  assert.equal(link(renderChurnPost({ finding: { id: 'SP-780', name: 'Visual cue on Console', status: 'queued', claims: 6 }, node: 'mini' })), ticket('SP-780'));
  const quiet = { id: 'SC-1175', name: 'x', status: 'in_review', hours: 2, holder: 'lane', waiting: 0, hallmarks: [], quietSince: Date.now() };
  assert.equal(link(renderQuietPost(quiet, { url: 'http://mac-mini.local:4180/t/SC-1175' })), ticket('SC-1175'));
  assert.equal(link(`ALARM: ${renderQuietPost(quiet)}`), ticket('SC-1175'), 'its id and name, no address');
  assert.equal(link('ALARM: phoebe: NO-20 "A name" has been quiet'), ticket('NO-20'));
  assert.equal(link(bus.labelPost('phoebe:', renderChurnPost({ finding: { id: 'NO-20', name: 'A name', status: 'queued', claims: 6 }, node: 'mini' }))), ticket('NO-20'), 'label before the emoji, as labelPost writes it');
  assert.equal(link('ALARM: New SQL for you to run: crm_changes.sql http://mac-mini.local:4180/tickets/SC-823 • crm_changes.sql — without it: stuck'), `${PAGE}mlist`, 'the /tickets/ address is taken out, not linked');
  assert.equal(link('ALARM: disk nearly full: 95% used'), `${PAGE}mlist`);
  assert.equal(link('ALARM: the queue is not getting shorter'), `${PAGE}mlist`);
  assert.equal(link('ALARM: auto-merge is latched off. Details: SP-711 "x" waits, SP-712 too'), `${PAGE}mlist`);
  assert.equal(link('ALARM: UTF-8 text broke the parser'), `${PAGE}mlist`, 'looks like an id, names no ticket');
  assert.equal(link('ALARM: SP-780 was claimed again'), `${PAGE}mlist`, 'an opening id with no quoted name');
});

test('a stamped post (the door adds "[machine] …" last) is still an alarm, and its text holds no stamp', async () => {
  const { stampMachineComment } = await import('../scripts/lib/machineComment.mjs');
  const stamped = stampMachineComment(bus.renderBusPost({ text: 'ALARM: heartbeat stopped', node: 'mac-mini', at: 'now' }));
  assert.match(stamped, /\[machine\]/, 'the fixture really carries the stamp');
  assert.equal(bus.isAlarmPost(stamped), true);
  assert.equal(bus.postMessage(stamped), 'ALARM: heartbeat stopped');
  const out = bus.alarmText({ projectName: 'StarCaster Bus', text: stamped, pageUrl: 'http://mac-mini.local:4180' });
  assert.equal(out, 'Alarm on StarCaster Bus from mac-mini\nALARM: heartbeat stopped\nhttp://mac-mini.local:4180/mlist');
  assert.doesNotMatch(out, /\[machine\]/);
});

test('a project is its own bus (SP-356): the wizard names its own slug; an older "<slug>-bus" still reads as a bus of its own', () => {
  assert.equal(bus.busProjectFor('normie'), 'normie');
  assert.equal(bus.separateBusSlug('normie'), 'normie-bus');
  assert.equal(bus.busIsOwnQueue({ projectSlug: 'normie', busProject: 'normie' }), true);
  assert.equal(bus.busIsOwnQueue({ projectSlug: 'normie', busProject: 'normie-bus' }), false);
  assert.equal(bus.busIsOwnQueue({ projectSlug: 'normie', busProject: null }), false);
  assert.equal(bus.busIsOwnQueue(null), false);
});

test('in the project\'s own queue the bus is its noticeboards only; in a bus project of its own, every ticket', () => {
  const tasks = [
    { id: 'NO-1', name: 'Team chat' },
    { id: 'NO-2', name: 'Pipeline pulse', tags: [{ name: 'noticeboard' }] },
    { id: 'NO-3', name: 'Build the poll page', tags: [{ name: 'feature' }] },
  ];
  assert.deepEqual(bus.busTickets(tasks, { ownQueue: true }).map((t) => t.id), ['NO-1', 'NO-2']);
  assert.deepEqual(bus.busTickets(tasks, { ownQueue: false }).map((t) => t.id), ['NO-1', 'NO-2', 'NO-3']);
  assert.deepEqual(bus.busTickets(undefined, { ownQueue: true }), []);
  // His word on a work ticket is never read as a stop word in his own queue.
  const withComments = bus.busTickets([
    { ...tasks[0], comments: [comment(1, 1000, 1, 'resume auto-merging', 'Dane')] },
    { ...tasks[2], comments: [comment(2, 2000, 1, 'pause the merges', 'Dane')] },
  ], { ownQueue: true });
  assert.deepEqual(bus.busMessages(withComments, { operatorId: 1, operatorOnly: true }).map((m) => m.text), ['resume auto-merging']);
});

test('busOfProject: "<slug>-bus" when the tracker has it, else the project when its queue holds a Team chat, else none', () => {
  const chat = [{ id: 'BE-1', name: 'Team chat', date_created: '1' }];
  assert.equal(bus.busOfProject('beta', { slugs: new Set(['beta', 'beta-bus']), tasks: chat }), 'beta-bus');
  assert.equal(bus.busOfProject('beta', { slugs: new Set(['beta']), tasks: chat }), 'beta');
  assert.equal(bus.busOfProject('beta', { slugs: new Set(['beta']), tasks: [{ id: 'BE-2', name: 'Work' }] }), null);
  assert.equal(bus.busOfProject('beta', { slugs: new Set(['beta']), tasks: [] }), null);
});

test('a steward\'s ticket for the operator is never filed in a claimable status (SP-356)', () => {
  const tags = ['noticeboard'];
  assert.match(bus.noticeboardFilingProblem({ status: undefined, tags }), /filed in Live .*never Queued, the default/);
  for (const status of ['Queued', 'rework', 'Building', 'Needs your input']) {
    assert.match(bus.noticeboardFilingProblem({ status, tags }), /is not work, so it is filed in Live/, status);
  }
  assert.equal(bus.noticeboardFilingProblem({ status: 'Live', tags }), null);
  assert.equal(bus.noticeboardFilingProblem({ status: 'live', tags: ['Noticeboard'] }), null);
  assert.equal(bus.noticeboardFilingProblem({ status: undefined, tags: ['feature'] }), null, 'work is filed as before');
  assert.equal(bus.noticeboardFilingProblem({ status: undefined, tags: undefined }), null);
  // The documented two steps: filed in Live with the tag, then `ask` moves it to his status.
  const question = bus.BUS_USES.find((u) => /steward filing a question/.test(u.use));
  assert.match(question.tracker, /task --list <busProject> --status Live --tags noticeboard/);
  assert.doesNotMatch(question.tracker, /lands in Queued/);
  assert.match(question.tracker, /then `ask --task <id> --status "Needs your input"`/);
});

test('bus-post\'s read-back of a new Team chat: both Live and the noticeboard tag must stick, each named when not (SP-356)', () => {
  assert.deepEqual(bus.teamChatReadBackProblems({ status: { status: 'live' }, tags: [{ name: 'noticeboard' }] }), []);
  const noTag = bus.teamChatReadBackProblems({ status: { status: 'Live' }, tags: [] });
  assert.deepEqual(noTag, ['it read back without the noticeboard tag, so it would count as work']);
  const queued = bus.teamChatReadBackProblems({ status: { status: 'queued' }, tags: [{ name: 'noticeboard' }] });
  assert.deepEqual(queued, ['it read back in status "queued", not "Live", so a loop could claim it']);
  assert.equal(bus.teamChatReadBackProblems({ status: { status: 'queued' } }).length, 2);
});

test('the alarm bus: its own busProject unchanged, else the home bus with the project named; the home project never falls back (SP-514)', () => {
  const home = { projectSlug: 'spirality', busProject: 'spirality' };
  assert.deepEqual(bus.alarmBusFor({ projectSlug: 'phoebe', busProject: 'phoebe' }, home), { bus: 'phoebe', viaHome: false });
  assert.deepEqual(bus.alarmBusFor({ projectSlug: 'phoebe', busProject: 'phoebe' }, null), { bus: 'phoebe', viaHome: false });
  assert.deepEqual(bus.alarmBusFor({ projectSlug: 'phoebe' }, home), { bus: 'spirality', viaHome: true, label: 'phoebe:' });
  assert.equal(bus.alarmBusFor({ projectSlug: 'spirality' }, { projectSlug: 'spirality', busProject: null }).bus, null, 'the home project is its own bus');
  assert.match(bus.alarmBusFor({ projectSlug: 'phoebe' }, { problem: 'bad json' }).why, /could not be read \(bad json\)/);
  assert.match(bus.alarmBusFor({ projectSlug: 'phoebe' }, { projectSlug: 'spirality', busProject: null }).why, /names none either/);
  assert.match(bus.alarmBusFor({ projectSlug: 'phoebe' }, null).why, /not looked up/);
  assert.match(bus.alarmBusFor({ projectSlug: 'phoebe', tracker: 'clickup' }, home).why, /tracker is "clickup"/, 'a project not on the tracker has nowhere to post');
  assert.equal(bus.alarmBusFor({ projectSlug: 'phoebe', tracker: 'api' }, home).viaHome, true);
});

test('labelPost starts a home-bus post with the project name and keeps ALARM: first so the alert phone still gets it (SP-514)', () => {
  assert.equal(bus.labelPost('phoebe:', 'Relay failed 5 times'), 'phoebe: Relay failed 5 times');
  assert.equal(bus.labelPost('phoebe:', 'ALARM: the relay failed'), 'ALARM: phoebe: the relay failed');
  assert.equal(bus.isAlarmPost(bus.renderBusPost({ text: bus.labelPost('phoebe:', 'ALARM: x'), node: 'mini', at: 'now' })), true);
  assert.equal(bus.labelPost('', 'ALARM: x'), 'ALARM: x');
});

test('isOtherProjectAlarm: only an ALARM another known project labelled, so the home project\'s own alarms still count (SP-514)', () => {
  const slugs = new Set(['spirality', 'phoebe', 'wavecenter']);
  assert.equal(bus.isOtherProjectAlarm('ALARM: phoebe: the relay failed', slugs, 'spirality'), true);
  assert.equal(bus.isOtherProjectAlarm('**From mini**\n\nALARM: wavecenter: x', slugs, 'spirality'), true, 'under the bus-post header too');
  assert.equal(bus.isOtherProjectAlarm('ALARM: heartbeat: a lane is quiet', slugs, 'spirality'), false, 'a word that is no project');
  assert.equal(bus.isOtherProjectAlarm('ALARM: spirality: x', slugs, 'spirality'), false, 'its own');
  assert.equal(bus.isOtherProjectAlarm('phoebe: ALARM: x', slugs, 'spirality'), false, 'not an alarm post at all');
});

test('labelPost does not label twice (SP-514)', () => {
  assert.equal(bus.labelPost('phoebe:', 'ALARM: phoebe: x'), 'ALARM: phoebe: x');
  assert.equal(bus.labelPost('phoebe:', 'ALARM: x'), 'ALARM: phoebe: x');
});
