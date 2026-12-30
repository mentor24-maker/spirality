/**
 * The pipeline video's drawing step (SP-877): headless Chrome draws each
 * frame of film.html, frame by frame, and ffmpeg turns them into video.
 * Every browser and ffmpeg this run starts is recorded in `children`, so
 * `stopChildren` can stop exactly those, by process id, however the run ends
 * (it never looks for "any Chrome").
 *
 * Chrome is started with `--use-mock-keychain` and never with a changed HOME:
 * a fake HOME made macOS show "Keychain Not Found" boxes with a harmful Reset
 * button (docs/PIPELINE_VIDEO.md).
 */
import http from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const HERE = import.meta.dirname;
const WEB = join(HERE, '..', 'web');
const MIME = { mjs: 'text/javascript', js: 'text/javascript', css: 'text/css', html: 'text/html', json: 'application/json', png: 'image/png', svg: 'image/svg+xml' };
/** How long one call to Chrome may take before the run fails (a frozen browser must not hold the lock for ever). */
export const CALL_LIMIT_MS = 120000;

/** A logo's own content type, from its first bytes (logos are saved without a file extension). */
export function logoType(body) {
  const head = body.subarray(0, 512).toString('latin1').trimStart();
  if (body[0] === 0x89 && body[1] === 0x50) return 'image/png';
  if (body[0] === 0xff && body[1] === 0xd8) return 'image/jpeg';
  if (head.startsWith('GIF8')) return 'image/gif';
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'image/webp';
  if (/^(<\?xml|<svg|<!--|<!doctype svg)/i.test(head)) return 'image/svg+xml';
  return 'application/octet-stream';
}

/** The browsers and ffmpeg processes this run started: [child, name]. */
const children = new Set();

/** Where a program is: the environment's choice, else the first of `candidates` that exists, else null. */
export function findProgram(envName, candidates) {
  const chosen = process.env[envName];
  if (chosen) return existsSync(chosen) ? chosen : null;
  return candidates.find((c) => existsSync(c)) ?? null;
}
export const chromePath = () => findProgram('FILM_CHROME', ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']);
export const ffmpegPath = () => findProgram('FILM_FFMPEG', ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg']);
export const ffprobePath = () => findProgram('FILM_FFPROBE', ['/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe', '/usr/bin/ffprobe']);

/** Set once the run is shutting down: nothing new may be started after that. */
let stopping = false;

/** Start a child in its own process group so its helpers go with it, and remember it. */
export function start(command, args, options) {
  if (stopping) throw new Error('the run is stopping');
  const child = spawn(command, args, { detached: true, ...options });
  children.add(child);
  child.once('close', () => children.delete(child));
  return child;
}

/** Stop every browser and ffmpeg this run started, and only those: the group first, the process itself as a fallback. */
export async function stopChildren() {
  const live = [...children];
  for (const child of live) {
    for (const target of [-child.pid, child.pid]) {
      try { process.kill(target, 'SIGTERM'); } catch { /* already gone */ }
    }
  }
  const gone = (child) => child.exitCode !== null || child.signalCode !== null;
  for (let i = 0; i < 25 && live.some((c) => !gone(c)); i++) await new Promise((r) => setTimeout(r, 200));
  for (const child of live.filter((c) => !gone(c))) {
    for (const target of [-child.pid, child.pid]) {
      try { process.kill(target, 'SIGKILL'); } catch { /* already gone */ }
    }
  }
  for (const child of live) children.delete(child);
}

/** The end of a run: refuse any new browser, then stop what is left until nothing this run started remains. */
export async function shutDown() {
  stopping = true;
  for (let i = 0; i < 10 && children.size; i++) await stopChildren();
}

/** Let a new run start things again (a test, or a second run in one process). */
export function resetStopping() {
  stopping = false;
}

/**
 * A small static server for the drawing: the Console's own code from
 * tracker/web at /web/, film.html at /film/film.html, and the run's
 * timeline and logos at /film/ from `workDir`.
 */
export async function serve(workDir) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = decodeURIComponent(req.url.split('?')[0]);
      if (url.includes('..')) throw new Error('no');
      const file = url.startsWith('/web/') ? join(WEB, url.slice(5))
        : url === '/film/film.html' ? join(HERE, 'film.html')
          : url === '/film/timeline.json' ? join(workDir, 'timeline.json')
            : /^\/film\/logos\/[a-z0-9_-]+$/i.test(url) ? join(workDir, url.slice(6)) : null; // never the run's copy of the database
      if (!file) throw new Error('no');
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': url.startsWith('/film/logos/') ? logoType(body) : (MIME[file.split('.').pop()] ?? 'application/octet-stream') });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.on('listening', r));
  return { url: `http://127.0.0.1:${server.address().port}/film/film.html`, close: () => server.close() };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One headless Chrome with the page open: `{ ev, shot, close }`. */
async function openPage(workDir, index, url) {
  const chrome = chromePath();
  const profile = join(workDir, `chrome${index}`);
  const child = start(chrome, ['--headless=new', '--use-mock-keychain', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--window-size=1920,1080', '--hide-scrollbars', '--force-device-scale-factor=1', '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  let target = null;
  for (let k = 0; k < 150 && !target; k++) {
    try {
      const port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0];
      target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page');
    } catch { /* not up yet */ }
    if (!target) await sleep(200);
  }
  if (!target) throw new Error('Chrome did not start');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('Chrome would not answer')); });
  let id = 0;
  const waiting = new Map();
  let pageError = null;
  // A browser that dies (or whose connection closes) ends every wait at once, so the run fails, cleans up and says why.
  const lost = () => {
    pageError ??= new Error('Chrome closed before the drawing was done');
    for (const [, no] of waiting.values()) no(pageError);
    waiting.clear();
  };
  ws.onclose = lost;
  child.once('close', lost);
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) {
      const call = waiting.get(d.id);
      if (!call) return; // answered after its time limit
      const [ok, no] = call;
      waiting.delete(d.id);
      if (d.error) no(new Error(d.error.message)); else ok(d.result);
    } else if (d.method === 'Runtime.exceptionThrown') {
      pageError = new Error(`the drawing failed: ${JSON.stringify(d.params.exceptionDetails).slice(0, 400)}`);
      for (const [, no] of waiting.values()) no(pageError);
    }
  };
  const cdp = (method, params = {}) => new Promise((ok, no) => {
    if (pageError) return no(pageError);
    const mine = ++id;
    const timer = setTimeout(() => { waiting.delete(mine); no(new Error(`Chrome stopped answering (${method} took over ${CALL_LIMIT_MS / 1000} seconds)`)); }, CALL_LIMIT_MS);
    waiting.set(mine, [(v) => { clearTimeout(timer); ok(v); }, (e) => { clearTimeout(timer); no(e); }]);
    ws.send(JSON.stringify({ id: mine, method, params }));
  });
  await cdp('Runtime.enable');
  await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url });
  const ev = async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r.result.value;
  };
  for (let k = 0; k < 300 && !(await ev('!!window.film').catch(() => false)); k++) {
    if (pageError) throw pageError;
    await sleep(200);
  }
  if (!(await ev('!!window.film'))) throw new Error('the drawing never finished loading');
  return {
    ev,
    shot: async () => Buffer.from((await cdp('Page.captureScreenshot', { format: 'jpeg', quality: 95, optimizeForSpeed: true })).data, 'base64'),
    close: () => { try { ws.close(); } catch { /* closing */ } },
  };
}

/**
 * Draw every frame in `workers` parallel browsers, each writing its own
 * part (part<N>.mp4). `onProgress(0..1)` after every 60 frames. Answers
 * `{ total, parts, stat }`, `stat` being the drawing's closing numbers.
 */
export async function renderFrames({ workDir, workers, onProgress = () => {} }) {
  if (!chromePath()) throw new Error('Chrome is not installed here (set FILM_CHROME to its program).');
  const ffmpeg = ffmpegPath();
  if (!ffmpeg) throw new Error('ffmpeg is not installed here (set FILM_FFMPEG to its program).');
  const site = await serve(workDir);
  try {
    const first = await openPage(workDir, 0, site.url);
    const total = await first.ev('film.TOTAL');
    first.close();
    await stopChildren();
    let drawn = 0;
    let stat = null;
    const parts = [];
    await Promise.all(Array.from({ length: workers }, async (_, i) => {
      const from = Math.floor((total * i) / workers);
      const to = Math.floor((total * (i + 1)) / workers);
      const page = await openPage(workDir, i + 1, site.url);
      const part = join(workDir, `part${i}.mp4`);
      parts[i] = part;
      const out = start(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', '60', '-c:v', 'mjpeg', '-i', '-',
        '-vf', 'scale=in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16',
        '-threads', '2', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', part], { stdio: ['pipe', 'inherit', 'inherit'] });
      let gone = false;
      const ended = new Promise((resolve, reject) => {
        out.once('close', (code) => { gone = true; if (code === 0) resolve(); else reject(new Error(`ffmpeg stopped with code ${code} making part ${i}`)); });
        out.once('error', (err) => { gone = true; reject(err); });
        out.stdin.on('error', () => {});
      });
      ended.catch(() => {});
      for (let f = from; f < to; f++) {
        await page.ev(`film.to(${f})`);
        const jpeg = await page.shot();
        // ffmpeg dying (a full disk, say) ends the run here, never a wait for a `drain` that cannot come.
        if (gone) await ended.then(() => { throw new Error(`ffmpeg stopped early making part ${i}`); });
        if (!out.stdin.write(jpeg)) await Promise.race([new Promise((r) => out.stdin.once('drain', r)), ended.then(() => { throw new Error(`ffmpeg stopped early making part ${i}`); })]);
        drawn += 1;
        if (drawn % 60 === 0) onProgress(drawn / total);
      }
      if (i === workers - 1) stat = await page.ev('film.stat()');
      out.stdin.end();
      await ended;
      page.close();
    }));
    await writeFile(join(workDir, 'parts.txt'), parts.map((p) => `file '${p}'`).join('\n'));
    return { total, parts, stat };
  } finally {
    site.close();
  }
}
