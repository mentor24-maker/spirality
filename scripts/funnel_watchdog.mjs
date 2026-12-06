/**
 * Is the tracker's public address answering, and if the tracker is fine but
 * the address is dead, reconnect Tailscale.
 *
 * Why (SP-490): after the Mini's desktop session ended and came back on
 * 2026-12-02, the tracker and `tailscaled` were both running, yet Funnel's
 * public relays accepted a connection and sent nothing for 20 minutes.
 * Restarting `tailscaled` and turning the Funnel route off and on did not
 * help; `tailscale down` then `up` brought it back in seconds. Only a person
 * noticed. This does it, once an hour at most, and says so on the bus.
 *
 *   node scripts/funnel_watchdog.mjs             check, repair, alert
 *   node scripts/funnel_watchdog.mjs --dry-run   read and print only: no down/up, nothing posted
 *
 * The checks:
 *   inside   http://127.0.0.1:<trackerPort>/me answers 401 (the tracker is up)
 *   outside  <trackerPageUrl>/me answers 401, through Vercel and Funnel. Not
 *            the ts.net name: a request from the Mini to its own tailnet name
 *            may stay inside the tailnet and answer while Funnel's public
 *            relays are dead.
 * Tracker not answering on the Mini: nothing is done (not this script's to
 * fix). Outside dead: checked once more after a short pause. Still dead:
 * `down`, then `up --hostname=<the name Tailscale holds now>`, then the
 * outside check until it answers or the wait runs out.
 *
 * Stamps (beside the lane logs, like the other watchdogs):
 *   funnel-reconnect.stamp  the last reconnect; at most one an hour
 *   funnel-alarm.stamp      the last ALARM; at most one every 6 hours, cleared
 *                           by the next good outside reading
 *
 * For the tests only: TAILSCALE_BIN (stand-in tailscale),
 * FUNNEL_WATCHDOG_INSIDE_URL and FUNNEL_WATCHDOG_OUTSIDE_URL (stand-ins for
 * the two addresses), FUNNEL_WATCHDOG_PAUSE_MS, FUNNEL_WATCHDOG_WAIT_MS.
 *
 * Exit 0 whatever it found or did (the relay must not be failed by its own
 * watchdog). Exit 1 when an alarm or note was due and its post did not land,
 * or the project config could not be read (a step that fails says so).
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { loadProjectConfig, namedProjectFolder } from '../lib/projectConfig.mjs';
import { expandHome, nodeName, postToBus } from './lib/watchdogDoorCalls.mjs';

const require = createRequire(import.meta.url);
const posts = require('../lib/watchdogPosts.js');

const DRY = process.argv.slice(2).includes('--dry-run');
const NOW = Date.now();
const NODE = nodeName();
const HOUR_MS = 60 * 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let CONFIG;
try {
  CONFIG = loadProjectConfig({ project: namedProjectFolder(process.env), env: process.env });
} catch (err) {
  console.error(`funnel: the project config could not be read (${String(err?.message || err)}). Nothing was checked or posted.`);
  process.exit(1);
}

if (!CONFIG.trackerPublicUrl) {
  console.log('funnel: this project sets no trackerPublicUrl, so no public address is watched');
  process.exit(0);
}
const PAGE_URL = String(CONFIG.trackerPageUrl || '').replace(/\/$/, '');
if (!PAGE_URL && !process.env.FUNNEL_WATCHDOG_OUTSIDE_URL) {
  console.log('funnel: this project sets no trackerPageUrl, so there is no outside address to check from here');
  process.exit(0);
}
const INSIDE = process.env.FUNNEL_WATCHDOG_INSIDE_URL || `http://127.0.0.1:${CONFIG.trackerPort}/me`;
const OUTSIDE = process.env.FUNNEL_WATCHDOG_OUTSIDE_URL || `${PAGE_URL}/me`;
const SOCKET = expandHome(CONFIG.tailscaleSocket || '');
const PAUSE_MS = Number(process.env.FUNNEL_WATCHDOG_PAUSE_MS ?? 20_000);
const WAIT_MS = Number(process.env.FUNNEL_WATCHDOG_WAIT_MS ?? 90_000);
const POLL_MS = Math.max(50, Math.min(5000, Math.floor(WAIT_MS / 6)));
const STAMP_DIR = posts.stampDir({ logDir: expandHome(CONFIG.logDir), slug: CONFIG.laneName || CONFIG.projectSlug });
const reconnectStamp = path.join(STAMP_DIR, 'funnel-reconnect.stamp');
const alarmStamp = path.join(STAMP_DIR, 'funnel-alarm.stamp');

const readStamp = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };
function writeStamp(f) {
  try {
    fs.mkdirSync(STAMP_DIR, { recursive: true });
    fs.writeFileSync(f, new Date(NOW).toISOString() + '\n');
  } catch (err) { console.log(`funnel: could not write ${path.basename(f)} (${String(err?.message || err)})`); }
}
const clearStamp = (f) => { try { fs.rmSync(f, { force: true }); } catch { /* nothing to clear */ } };

/** One GET: `{ ok, answered }`. ok means 401, the tracker's answer to a request with no token. */
async function probe(url) {
  try {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15_000) });
    return { ok: res.status === 401, answered: `HTTP ${res.status}` };
  } catch (err) {
    const why = String(err?.cause?.code || err?.name || err?.message || err);
    return { ok: false, answered: why === 'TimeoutError' ? 'no answer within 15 seconds' : `no answer (${why})` };
  }
}

function findTailscale() {
  if (process.env.TAILSCALE_BIN) return process.env.TAILSCALE_BIN;
  return ['/opt/homebrew/opt/tailscale/bin/tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale']
    .find((c) => fs.existsSync(c)) || '';
}

/** Run `tailscale --socket S <args>`: `{ ok, said }`. */
function ts(bin, args) {
  const r = spawnSync(bin, ['--socket', SOCKET, ...args], { encoding: 'utf8', timeout: 60_000 });
  const said = String(r.stderr || r.stdout || '').trim().split('\n').find(Boolean) || '';
  if (r.error) return { ok: false, said: r.error.code === 'ETIMEDOUT' ? 'it timed out' : String(r.error.message), out: '' };
  return { ok: r.status === 0, said: said.slice(0, 200) || `it exited ${r.status}`, out: String(r.stdout || '') };
}

async function alarm(failedStep, answered) {
  const text = posts.renderFunnelAlarm({
    node: NODE,
    checked: `the tracker at ${INSIDE}, and the public address at ${OUTSIDE}`,
    answered,
    failedStep,
    handCommand: `tailscale --socket ${SOCKET || '<the tailscaleSocket in the project config>'} down; tailscale --socket ${SOCKET || '<the tailscaleSocket in the project config>'} up --hostname=<the Mini's name>`,
  });
  if (!posts.dueAgain({ lastAt: readStamp(alarmStamp), now: NOW, everyMs: posts.REPOST_EVERY_MS })) {
    console.log('funnel: already alarmed within the last 6h, not posting again');
    return 0;
  }
  const sent = postToBus(text);
  if (!sent.ok) {
    console.log(`funnel: could NOT post the alarm to the bus (${sent.why}); the next wake tries again`);
    return 1;
  }
  writeStamp(alarmStamp);
  console.log('funnel: alarm posted to the bus');
  return 0;
}

async function main() {
  const inside = await probe(INSIDE);
  if (!inside.ok) {
    console.log(`funnel: the tracker does not answer on the Mini (${inside.answered} at ${INSIDE}); that is not this watchdog's to fix, nothing done`);
    return 0;
  }
  let outside = await probe(OUTSIDE);
  if (outside.ok) {
    if (!DRY) clearStamp(alarmStamp);
    console.log(`funnel: all answering (tracker ${inside.answered} on the Mini, public address ${outside.answered}); nothing to do`);
    return 0;
  }
  console.log(`funnel: public address ${OUTSIDE} did not answer (${outside.answered}) while the tracker does; checking once more in ${Math.round(PAUSE_MS / 1000)}s`);
  await sleep(DRY ? 0 : PAUSE_MS);
  outside = await probe(OUTSIDE);
  if (outside.ok) { console.log('funnel: it answered the second time (a blip); nothing done'); return 0; }

  const last = Date.parse(readStamp(reconnectStamp));
  if (Number.isFinite(last) && NOW - last < HOUR_MS) {
    console.log(`funnel: the public address is still dead (${outside.answered}) but Tailscale was reconnected at ${new Date(last).toISOString()}, less than an hour ago; not reconnecting again`);
    return 0;
  }

  const bin = findTailscale();
  if (DRY) {
    console.log(`funnel: --dry-run: the public address is dead (${outside.answered}); would run, with ${bin || 'tailscale (not found here)'}: read the Mini's name from status, down, up --hostname=<that name>, then check again; nothing was run or posted`);
    return 0;
  }
  if (!bin) return alarm('tailscale is not installed here', outside.answered);
  if (!SOCKET) return alarm('the project config names no tailscaleSocket', outside.answered);

  // Stamp before acting: a reconnect that fails is still one attempt this hour.
  writeStamp(reconnectStamp);
  const status = ts(bin, ['status', '--json']);
  let name = '';
  try { name = String(JSON.parse(status.out)?.Self?.HostName || ''); } catch { name = ''; }
  if (!status.ok || !name) return alarm(`reading the Mini's saved name (status --json): ${status.said}`, outside.answered);
  const down = ts(bin, ['down']);
  if (!down.ok) return alarm(`down: ${down.said}`, outside.answered);
  const up = ts(bin, ['up', `--hostname=${name}`]);
  if (!up.ok) return alarm(`up: ${up.said} (Tailscale is DOWN until up runs)`, outside.answered);

  const until = Date.now() + WAIT_MS;
  let after = outside;
  do {
    await sleep(POLL_MS);
    after = await probe(OUTSIDE);
  } while (!after.ok && Date.now() < until);

  if (!after.ok) return alarm('', `${after.answered} at the public address after the reconnect (tracker: ${inside.answered})`);
  console.log(`funnel: reconnected Tailscale (down, up --hostname=${name}); the public address answers ${after.answered} again`);
  const sent = postToBus(posts.renderFunnelReconnected({ node: NODE, url: OUTSIDE }));
  if (!sent.ok) {
    console.log(`funnel: could NOT post the reconnect note to the bus (${sent.why})`);
    return 1;
  }
  return 0;
}

process.exit(await main());
