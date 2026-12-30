/**
 * apiTracker.mjs — the tracker's own API behind the door's tracker methods
 * (task 86bctjb8j, Phase 2 of docs/TRACKER_MVP.md). The same methods as
 * clickupTracker.mjs, calling tracker/server.mjs over HTTP with the loop's
 * own token, so `npm run clickup -- <command>` can work a queue in the
 * tracker with every command, guard and output unchanged.
 *
 * Every method answers the raw `{ res, json, text }` the door reads, and the
 * objects in `json` are ClickUp-shaped (`comment_text`, `user.id`, `date`,
 * `status.status`, `status.type`, `assignees`, `priority.priority`), so
 * neither the door nor `lib/` reads anything new. The translation lives here
 * and only here:
 *
 *   ClickUp                         the tracker
 *   a list id                       a project slug: the configured Loop Queue
 *                                   list means `project`; any other value is
 *                                   taken as a slug itself
 *   assignees { add, rem }          the one `assignee` (actor id) a ticket has
 *   priority 1..4                   "urgent" .. "low"
 *   markdown_description            description
 *   a rich-text comment (blocks)    its markdown: bold, italic, code and
 *                                   code-block runs keep their marks
 *   a ticket id, any case           the store's id, upper case (`AL-1`):
 *                                   ClickUp ids are lower case and lib/
 *                                   lowercases what it reads (waitsOn)
 *   a ticket's web page             the API's own `<trackerApiUrl>/tickets/<id>`
 *                                   (JSON, signed in; no web page until
 *                                   Phase 3): one word ending in the id, as
 *                                   lib/conflictWork reads a filed ticket back
 *   a reply on comment C            a comment on C's ticket with parent C
 *
 * A guarded write (`updateTask(..., { ifStatus })`) is the store's atomic
 * guard: a raced claim is refused by the store and answers HTTP 409 with
 * `moved: true`, writing nothing. ClickUp has no such guard; the door's own
 * read-then-compare still runs before it on either tracker.
 *
 * With this tracker the project config's operator and machine ids are the
 * tracker's actor ids, so `user.id` compares as it does on ClickUp.
 *
 * The machine stamp is not written (SP-26): every comment carries its
 * author's actor, and every comment this door hands back says that actor's
 * kind as `user.kind` ('human' or 'machine'), which is what the readers ask
 * (lib/machineComment.js isMachineAuthored). Comments imported from ClickUp
 * keep their stamp text as history, and the readers ignore it.
 *
 * The token is handed in, never printed and never logged.
 */

import { PRIORITY_VALUE, QUEUED, TERMINAL_STATUSES } from '../lib/loopStatuses.mjs';
import { TRACKER_SEATS } from '../lib/expectedSecrets.mjs';
import { fenceFor } from '../lib/operatorCard.mjs';

/** A ticket's class fields (SP-345), by the API's names; createTask and updateTask pass each through. */
const CLASS_KEYS = Object.freeze(['type', 'startedBy', 'outcome']);

/** ClickUp's priority number -> the tracker's name. */
const PRIORITY_NAME = Object.freeze(Object.fromEntries(Object.entries(PRIORITY_VALUE).map(([k, v]) => [v, k])));

/** fetch says only "fetch failed"; the reason (ECONNRESET, ECONNREFUSED, ...) is on its cause. */
function unreachable(err) {
  const cause = err?.cause ? [err.cause.code, err.cause.message].filter(Boolean).join(': ') : '';
  const why = [err?.message || String(err), cause].filter(Boolean).join(' — ');
  return { res: { ok: false, status: 0, headers: { get: () => null } }, json: null, text: `the request never reached the tracker (${why})` };
}

/** An answer made here, not by the server: a refusal the door reports like any failed write. */
function refused(status, message, extra = {}) {
  const json = { err: message, ...extra };
  return { res: { ok: false, status, headers: { get: () => null } }, json, text: JSON.stringify(json) };
}

/** Swap an answer's body for the ClickUp-shaped one, keeping its HTTP status. */
function withJson(out, json) {
  return { ...out, json, text: JSON.stringify(json) };
}

/** One ClickUp rich-text run as markdown, keeping the marks the operator card uses. */
function runMarkdown(run) {
  const text = String(run?.text ?? '');
  const a = run?.attributes || {};
  // The fence is longer than any backtick run inside, so a ``` of Dane's
  // own cannot close the block early.
  if (a['code-block']) { const fence = fenceFor(text); return `${fence}\n${text.endsWith('\n') ? text : `${text}\n`}${fence}`; }
  if (!text.trim()) return text;
  // Marks go round the words, never round the spaces either side of them.
  const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  if (a.code) return `${lead}\`${core}\`${trail}`;
  if (a.bold && a.italic) return `${lead}***${core}***${trail}`;
  if (a.bold) return `${lead}**${core}**${trail}`;
  if (a.italic) return `${lead}*${core}*${trail}`;
  return text;
}

/** A ClickUp comment body as the markdown text the tracker stores. */
function commentText(body) {
  if (typeof body?.comment_text === 'string') return body.comment_text;
  if (Array.isArray(body?.comment)) return body.comment.map(runMarkdown).join('');
  return '';
}

const ms = (iso) => String(Date.parse(iso));

/**
 * Which environment variable holds this caller's tracker token. Each loop
 * has its own sign-in, kept in Doppler under its own name
 * (`TRACKER_TOKEN_LOOP_BUILD`, ...). Its runner sets `TRACKER_TOKEN_NAME` to
 * that NAME, never the value, so the token reaches only the door's own
 * process (through `doppler run`) and never the loop session's environment.
 * Without it (a session started by hand), the hand-run seat's
 * (`TRACKER_TOKEN_HAND_RUN`). Only a machine seat's secret is accepted
 * (TRACKER_SEATS, plus the project's own lanes when the door passes
 * projectSeats(config)): any other name is refused, above all the
 * operator's own, so a loop can never sign in as him or be pointed at
 * another key. A lane's runner that is refused here is a lane the project
 * config's `projectLanes` does not name, and the message says so.
 */
export function trackerTokenEnv(env = process.env, seats = TRACKER_SEATS) {
  const name = env.TRACKER_TOKEN_NAME;
  if (name == null || name === '') {
    const handRun = seats.find((s) => s.handRun && s.kind === 'machine');
    if (!handRun) throw new Error('no TRACKER_TOKEN_NAME is set and no hand-run seat is listed in TRACKER_SEATS.');
    return handRun.secret;
  }
  const machine = seats.filter((s) => s.kind === 'machine').map((s) => s.secret);
  if (!machine.includes(name)) {
    // The projectLanes hint only for a name a lane's runner would export
    // (TRACKER_TOKEN_<LANE>), never for a listed seat such as the operator's.
    const laneLike = /^TRACKER_TOKEN_[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/.test(name) && name !== 'TRACKER_TOKEN_NAME' && !seats.some((s) => s.secret === name);
    const hint = laneLike ? ` A lane of this project's own signs in only once its name is in the project config's "projectLanes".` : '';
    throw new Error(`TRACKER_TOKEN_NAME must name a loop's own tracker secret (${machine.join(', ')}), not "${name}".${hint}`);
  }
  return name;
}

/**
 * `token` is the loop's tracker token (see trackerTokenEnv). `baseUrl` is the
 * project config's `trackerApiUrl` (the address the loops call). `project` is the tracker's project slug and
 * `listId` the configured Loop Queue list it stands for. `timeoutMs`
 * defaults to one minute. `log` takes the one request-count line (stderr in
 * the door). `refusedWaitMs` (SP-885) is the one allowance, for the whole
 * command, of time to keep retrying a connection the tracker refused (it is
 * restarting); 0 or unset never retries. `refusedPauseMs` is the pause between
 * tries.
 */
export function createApiTracker({ token, baseUrl, project, listId, timeoutMs, refusedWaitMs, refusedPauseMs = 1000, log = console.error } = {}) {
  if (!baseUrl) throw new Error('the api tracker needs a trackerApiUrl (or a trackerUrl).');
  if (!project) throw new Error('the api tracker needs a project slug.');
  const BASE = String(baseUrl).replace(/\/+$/, '');
  const HTTP_TIMEOUT_MS = Number(timeoutMs) || 60 * 1000;
  let requests = 0;
  const REFUSED_ALLOWANCE_MS = Math.max(0, Number(refusedWaitMs) || 0);
  let refusedLeftMs = REFUSED_ALLOWANCE_MS;

  /**
   * Run one fetch, retrying only a refused connection (ECONNREFUSED): the
   * request never reached the server, so sending it again cannot act twice.
   * A reset or a timeout may have been acted on and is never retried (SP-102).
   * The allowance is shared by every call in the command, and any HTTP answer
   * refills it. Returns the fetch's response, or the `unreachable` answer.
   */
  async function sendWithRefusedRetry(doFetch) {
    let waiting = false;
    let waitedMs = 0;
    for (;;) {
      try {
        const res = await doFetch();
        refusedLeftMs = REFUSED_ALLOWANCE_MS;
        if (waiting) log(`tracker: answering again after ${Math.round(waitedMs / 100) / 10}s of refused connections`);
        return { response: res };
      } catch (err) {
        const refusedNow = err?.cause?.code === 'ECONNREFUSED';
        if (!refusedNow || refusedLeftMs <= 0) {
          const out = unreachable(err);
          if (waitedMs > 0) out.text = `${out.text.slice(0, -1)}; kept trying for ${Math.round(waitedMs / 100) / 10}s)`;
          return { failed: out };
        }
        const pause = Math.min(Number(refusedPauseMs) || 0, refusedLeftMs);
        if (!waiting) { waiting = true; log(`tracker: connection refused, retrying for up to ${Math.round(refusedLeftMs / 100) / 10}s (it may be restarting)`); }
        refusedLeftMs -= Math.max(pause, 1);
        waitedMs += Math.max(pause, 1);
        await new Promise((r) => setTimeout(r, pause));
      }
    }
  }
  /** Actor names, read once per run: the API's answers carry ids only. */
  const names = new Map();
  /** Actor kinds ('human' | 'machine'), read with the names. */
  const kinds = new Map();
  /** Comment id -> its ticket, from every comment this run has read or written.
   *  A reply is posted on the ticket, so the ticket must be known. */
  const commentTicket = new Map();

  async function call(method, path, body) {
    requests += 1;
    let res;
    try {
      // One connection per request, never a kept-alive one (SP-102). The door
      // runs `gh` and `git` synchronously, which freezes this process; after
      // `gh pr merge` (six seconds) the server had already closed the idle
      // connection (its keep-alive is five), the next POST went out on it and
      // was reset, and fetch retries only a GET. On the relay that POST was
      // the merge marker, after every merge. A fresh connection to the Mini
      // costs a millisecond; retrying a write instead could post it twice.
      // A refused connection (SP-885) is different: it never reached the
      // server, so sendWithRefusedRetry sends it again; a reset or a timeout
      // may have been acted on and is never retried.
      const sent = await sendWithRefusedRetry(() => fetch(`${BASE}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Connection: 'close' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      }));
      if (sent.failed) return sent.failed;
      res = sent.response;
    } catch (err) {
      return unreachable(err);
    }
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    // The door prints `json.err`; the server says `message`.
    if (!res.ok && json && json.message && !json.err) json = { ...json, err: json.message };
    return { res, json, text };
  }

  /**
   * A file's bytes, the one answer that is not JSON. `bytes` is a Buffer on
   * success; a refusal's JSON message is read as `call` reads it.
   */
  async function download(path) {
    requests += 1;
    let res;
    try {
      const sent = await sendWithRefusedRetry(() => fetch(`${BASE}${path}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Connection: 'close' },
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      }));
      if (sent.failed) return sent.failed;
      res = sent.response;
    } catch (err) {
      return unreachable(err);
    }
    if (res.ok) {
      try {
        return { res, bytes: Buffer.from(await res.arrayBuffer()), json: null, text: '' };
      } catch (err) {
        return { ...unreachable(err), text: `the file did not arrive whole (${err?.message || err})` };
      }
    }
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (json && json.message && !json.err) json = { ...json, err: json.message };
    return { res, json, text };
  }

  // Tracker ids are a capital prefix and a number (tracker/store.mjs refuses
  // any other prefix), and the store looks them up exactly; lib/waitsOn.js
  // lowercases the ids it reads, as ClickUp's are. So any case is the same id.
  const ticketPath = (id) => `/tickets/${encodeURIComponent(String(id).toUpperCase())}`;
  const projectFor = (list) => (list == null || String(list) === String(listId) ? project : String(list));

  /** An actor's name, or `actor <id>` when it cannot be read. Never fails the caller. */
  async function nameOf(id) {
    if (id == null) return null;
    if (!names.has(id)) {
      const out = await call('GET', `/actors/${encodeURIComponent(id)}`);
      names.set(id, out.res.ok && out.json?.name ? out.json.name : `actor ${id}`);
      const kind = out.res.ok ? out.json?.kind : null;
      if (kind === 'human' || kind === 'machine' || kind === 'delegate') kinds.set(id, kind);
    }
    return names.get(id);
  }

  /** An actor's kind, read with its name; null when it could not be read. */
  async function kindOf(id) {
    if (id == null) return null;
    await nameOf(id);
    return kinds.get(id) ?? null;
  }

  async function taskFromTicket(t) {
    const assignees = t.assignee == null ? [] : [{ id: t.assignee, username: await nameOf(t.assignee) }];
    return {
      id: t.id,
      name: t.name,
      description: t.description,
      markdown_description: t.description,
      text_content: t.description,
      status: { status: t.status, type: TERMINAL_STATUSES.includes(t.status) ? 'closed' : 'custom' },
      priority: t.priority ? { priority: t.priority, id: String(PRIORITY_VALUE[t.priority] ?? '') } : null,
      assignees,
      tags: (t.tags || []).map((name) => ({ name })),
      list: { id: t.project, name: t.project },
      // The API route tracker/server.mjs serves for this ticket (a web page
      // comes in Phase 3). It must stay one word whose last path part is the
      // id: the relay's conflict trail reads the filed ticket's id back from
      // it (lib/conflictWork.js findConflictTicket).
      url: `${BASE}/tickets/${t.id}`,
      date_created: ms(t.createdAt),
      date_updated: ms(t.updatedAt),
      version: t.version,
      // Its place in its queue (SP-249), or null; the order rule reads it.
      place: t.place ?? null,
      // Its class (SP-345, lib/ticketClass.js): each a value or null. ClickUp
      // has no such fields, so a ClickUp task never carries these keys.
      type: t.type ?? null,
      started_by: t.startedBy ?? null,
      ...(t.suggestion ? { suggestion: t.suggestion } : {}),
      outcome: t.outcome ?? null,
    };
  }

  async function commentFromRow(c) {
    commentTicket.set(String(c.id), c.ticket);
    return {
      id: String(c.id),
      comment_text: c.body,
      comment: [{ text: c.body }],
      user: { id: c.author, username: await nameOf(c.author), kind: await kindOf(c.author) },
      date: ms(c.createdAt),
      parent: c.parent == null ? null : String(c.parent),
    };
  }

  /** The ticket with its comments (oldest first), as the server answers it. */
  const readTicket = (id) => call('GET', ticketPath(id));

  /** ClickUp's `{ add, rem }` as the one assignee a ticket can carry; undefined = untouched. */
  function assigneeChange(assignees) {
    if (!assignees) return { value: undefined };
    const add = assignees.add || [];
    const rem = assignees.rem || [];
    if (add.length > 1) return { error: `the tracker holds one assignee per ticket; asked to add ${add.length} (${add.join(', ')}).` };
    if (add.length === 1) return { value: Number(add[0]) };
    if (rem.length) return { value: null };
    return { value: undefined };
  }

  async function postOn(ticket, body, parent = null) {
    const text = commentText(body);
    const out = await call('POST', `${ticketPath(ticket)}/comments`, parent == null ? { body: text } : { body: text, parent: Number(parent) });
    if (!out.res.ok) return out;
    return withJson(out, await commentFromRow(out.json));
  }

  return {
    name: 'api',

    /** The one line saying how many requests this run made; the tracker has no per-minute budget. */
    reportLimits() {
      if (requests) log(`  tracker: ${requests} request(s) this run`);
    },

    async whoAmI() {
      const out = await call('GET', '/me');
      if (!out.res.ok) return out;
      names.set(out.json.id, out.json.name);
      if (out.json.kind === 'human' || out.json.kind === 'machine') kinds.set(out.json.id, out.json.kind);
      return withJson(out, { user: { id: out.json.id, username: out.json.name, email: `${out.json.kind} actor in the tracker` } });
    },

    /** The configured project's details (name, prefix, GitHub repository, ...). Read-only. */
    projectDetails: () => call('GET', `/projects/${encodeURIComponent(project)}`),

    /**
     * The configured project's pipeline controls (SP-224) as `{ controls:
     * [{ key, value, isDefault }] }`, defaults included. Read-only.
     */
    async pipelineSettings(slug = project) {
      const out = await call('GET', `/pipeline-controls/${encodeURIComponent(slug)}`);
      if (!out.res.ok) return out;
      if (!Array.isArray(out.json?.controls) || !out.json.controls.length) return refused(502, 'the tracker answered without any pipeline controls.');
      return out;
    },

    /** The configured project's own lanes as the tracker keeps them, `{ project, lanes }`. Read-only. */
    projectLanes: () => call('GET', `/pipeline-controls/${encodeURIComponent(project)}/lanes`),
    /** Send the project config's own lanes (its `projectLanes`); the answer is the list as stored. */
    healthReports: () => call('GET', `/health-reports/${encodeURIComponent(project)}`),
    clearHealth: (check) => call('DELETE', `/health-reports/${encodeURIComponent(project)}?check=${encodeURIComponent(check)}`),
    reportHealth: (report) => call('PUT', `/health-reports/${encodeURIComponent(project)}`, report),
    setProjectLanes: (lanes) => call('PUT', `/pipeline-controls/${encodeURIComponent(project)}/lanes`, { lanes }),

    /**
     * Every project's pipeline controls this sign-in may see, `{ projects:
     * [{ project: { slug, name }, own, controls }] }`: what the relay reads
     * for each project's Quiet Days Before Moving (SP-277). Read-only.
     */
    async allPipelineControls() {
      const out = await call('GET', '/pipeline-controls');
      if (!out.res.ok) return out;
      if (!Array.isArray(out.json?.projects)) return refused(502, 'the tracker answered the pipeline controls without a list of projects.');
      return out;
    },

    /**
     * Spirality's releases (SP-265): `{ ownProject, ownRelease, projects:
     * [{ slug, name, own, release, history }] }` for every project this
     * sign-in may see. Read-only.
     */
    async releases() {
      const out = await call('GET', '/releases');
      if (!out.res.ok) return out;
      if (!Array.isArray(out.json?.projects)) return refused(502, 'the tracker answered the releases without a list of projects.');
      return out;
    },
    /** Which commit the running tracker loaded (`{ commit, startedAt }`, commit null when it could not say), SP-618. Read-only. */
    running: () => call('GET', '/running'),
    /** One project's release record (`{ slug, own, release, history }`), for a read-back. */
    projectRelease: (slug) => call('GET', `/releases/${encodeURIComponent(slug)}`),
    /** Name a release for a project; the answer is the record as stored. */
    nameRelease: (slug, release) => call('PUT', `/releases/${encodeURIComponent(slug)}`, { release }),
    /** Roll a project back to the release it ran before; the answer is the record as stored. */
    rollBackRelease: (slug) => call('POST', `/releases/${encodeURIComponent(slug)}/back`, {}),

    /**
     * Move a ticket, with every comment, file and event on it, into project
     * `slug` under that project's next id; the answer names the new id
     * (`ticket.id`), the old one (`from`) and the comment count. The old id
     * keeps finding the ticket.
     */
    moveTicket: (task, slug) => call('POST', `${ticketPath(task)}/move`, { project: slug }),
    /** The ticket as the tracker stores it, with every comment (replies too), for a read-back. */
    ticketRecord: (task) => readTicket(task),

    /**
     * Which files each open pull request on the configured project changes
     * (SP-349): `{ project, pullRequests: [{ number, ticket, repo, head,
     * files, readAt }] }`. Read-only.
     */
    async prFiles() {
      const out = await call('GET', `/pr-files/${encodeURIComponent(project)}`);
      if (!out.res.ok) return out;
      if (!Array.isArray(out.json?.pullRequests)) return refused(502, 'the tracker answered the pull request files without a list.');
      return out;
    },
    /** Record pull request `number`'s files (`{ ticket, repo, head, files }`); the answer is the record as stored. */
    recordPrFiles: (number, body) => call('PUT', `/pr-files/${encodeURIComponent(project)}/${encodeURIComponent(String(number))}`, body),
    /** Forget pull request `number`'s files (it merged or closed); `{ forgotten }` says whether there was a record. */
    forgetPrFiles: (number) => call('DELETE', `/pr-files/${encodeURIComponent(project)}/${encodeURIComponent(String(number))}`),

    /**
     * The configured project's API usage rows (SP-398): `{ project, rows,
     * byModel }`, newest first. Read-only.
     */
    async listUsage() {
      const out = await call('GET', `/projects/${encodeURIComponent(project)}/usage`);
      if (!out.res.ok) return out;
      if (!Array.isArray(out.json?.rows)) return refused(502, 'the tracker answered the API usage without a list of rows.');
      return out;
    },
    /** Record one API usage row (`{ at, action, model, ticket, input, output, cacheWrite, cacheRead, session, account }`); the answer is the row as stored, 409 when the session already has one for that model. */
    recordUsage: (body) => call('POST', `/projects/${encodeURIComponent(project)}/usage`, body),

    /**
     * What the paid API key has spent today and this month over every
     * project, and whether more is allowed (SP-890): `{ verdict, today,
     * month, limit, secondsToMidnight, unknownModels }`. Read-only.
     */
    paidApiSpend: () => call('GET', '/paid-api-spend'),

    /** The tracker has no spaces: its one "list" is the configured project. */
    listsInSpace: async () => ({ res: { ok: true, status: 200, headers: { get: () => null } }, json: { lists: [{ id: project, name: `${project} (tracker project)` }] }, text: '' }),
    foldersInSpace: async () => ({ res: { ok: true, status: 200, headers: { get: () => null } }, json: { folders: [] }, text: '' }),

    /** The whole queue on page 0; `last_page` is always true. Closed (Live)
     *  tickets only with `includeClosed`, as on ClickUp. Descriptions are
     *  always included, so `markdown` needs no extra request. */
    async listTasksPage(list, page, { includeClosed = false } = {}) {
      const slug = projectFor(list);
      if (page > 0) {
        const json = { tasks: [], last_page: true };
        return { res: { ok: true, status: 200, headers: { get: () => null } }, json, text: JSON.stringify(json) };
      }
      const out = await call('GET', `/projects/${encodeURIComponent(slug)}/tickets${includeClosed ? '' : '?open=true'}`);
      if (!out.res.ok || !Array.isArray(out.json?.tickets)) return out;
      const tasks = [];
      for (const t of out.json.tickets) tasks.push(await taskFromTicket(t));
      return withJson(out, { tasks, last_page: true });
    },

    async getTask(task) {
      const out = await readTicket(task);
      if (!out.res.ok || !out.json?.id) return out;
      for (const c of out.json.comments || []) commentTicket.set(String(c.id), c.ticket);
      return withJson(out, await taskFromTicket(out.json));
    },

    /**
     * When the ticket entered its current status, in ClickUp's "Time in
     * Status" shape (`current_status.total_time.since`, milliseconds), from
     * the ticket's history: the newest status move, or its filing when it
     * never moved. Only `since` is filled; the tracker keeps no per-minute
     * totals.
     */
    async getTimeInStatus(task) {
      const out = await call('GET', `${ticketPath(task)}/events`);
      if (!out.res.ok) return out;
      if (!Array.isArray(out.json?.events)) return refused(502, 'the tracker answered without a ticket history.');
      const moves = out.json.events.filter((e) => e.field === 'status' || e.field === 'created');
      const last = moves[moves.length - 1];
      if (!last) return refused(502, `the tracker's history of ${task} has no filing or status move.`);
      return withJson(out, { current_status: { status: last.to, total_time: { since: ms(last.at) } } });
    },

    /**
     * A ticket's status moves, oldest first, as `{ moves: [{ at, to }] }`
     * (`at` in milliseconds): its filing, into the status it was filed in,
     * then every status change. For `stage-counts` (SP-206).
     */
    async getStatusHistory(task) {
      const out = await call('GET', `${ticketPath(task)}/events`);
      if (!out.res.ok) return out;
      if (!Array.isArray(out.json?.events)) return refused(502, 'the tracker answered without a ticket history.');
      const moves = out.json.events
        .filter((e) => e.field === 'status' || e.field === 'created')
        .map((e) => ({ at: ms(e.at), to: e.to }));
      if (!moves.length) return refused(502, `the tracker's history of ${task} has no filing or status move.`);
      return withJson(out, { moves });
    },

    async createTask(list, fields) {
      const body = {
        name: fields.name,
        description: fields.markdown_description ?? fields.description ?? '',
        status: fields.status || QUEUED,
      };
      if (fields.priority != null) body.priority = PRIORITY_NAME[fields.priority] ?? fields.priority;
      if (fields.tags) body.tags = fields.tags;
      for (const key of CLASS_KEYS) if (fields[key] != null) body[key] = fields[key];
      const out = await call('POST', `/projects/${encodeURIComponent(projectFor(list))}/tickets`, body);
      if (!out.res.ok) return out;
      return withJson(out, await taskFromTicket(out.json));
    },

    /**
     * Change a ticket. `ifStatus` is the store's atomic guard: if the ticket
     * is no longer in that status nothing is written and the answer is HTTP
     * 409 with `moved: true`. The answer on success is the ticket as the
     * store read it back inside the same write.
     */
    async updateTask(task, fields, { ifStatus } = {}) {
      const body = {};
      if (fields.status !== undefined) body.status = fields.status;
      if (fields.name !== undefined) body.name = fields.name;
      if (fields.markdown_description !== undefined) body.description = fields.markdown_description;
      else if (fields.description !== undefined) body.description = fields.description;
      if (fields.priority !== undefined) body.priority = fields.priority == null ? null : (PRIORITY_NAME[fields.priority] ?? fields.priority);
      for (const key of CLASS_KEYS) if (fields[key] !== undefined) body[key] = fields[key];
      const who = assigneeChange(fields.assignees);
      if (who.error) return refused(400, who.error);
      if (who.value !== undefined) body.assignee = who.value;
      if (ifStatus !== undefined && ifStatus !== null) body.ifStatus = ifStatus;
      const out = await call('PATCH', ticketPath(task), body);
      if (out.res.status === 409) return { ...out, moved: true };
      if (!out.res.ok || !out.json?.ticket) return out;
      return withJson(out, await taskFromTicket(out.json.ticket));
    },

    /** A project's tags, saved and in use, as `{ tags: [{ name, ... }] }` (SP-356). */
    listProjectTags: (slug) => call('GET', `/projects/${encodeURIComponent(projectFor(slug))}/tags`),

    /** Save a tag on a project's list; one already there (any case) is HTTP 409. */
    addProjectTag: (slug, name, description = '') => call('POST', `/projects/${encodeURIComponent(projectFor(slug))}/tags`, { name, description }),

    /** Add or drop one tag, guarded on the version read just before, so a
     *  tag written by someone else in between is never overwritten. Any
     *  write in between (a status move, a comment) bumps that version, so a
     *  refused write is re-read and tried once more before it says "moved";
     *  ClickUp's tag call has no guard and never refuses for that. */
    async setTag(task, name, on) {
      const has = (t) => t.toLowerCase() === String(name).toLowerCase();
      let out;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const read = await readTicket(task);
        if (!read.res.ok || !read.json?.id) return read;
        const tags = read.json.tags || [];
        const next = on ? (tags.some(has) ? tags : [...tags, name]) : tags.filter((t) => !has(t));
        out = await call('PATCH', ticketPath(task), { tags: next, ifVersion: read.json.version });
        if (out.res.status !== 409) return out;
      }
      return { ...out, moved: true };
    },

    /**
     * Every top-level comment on the ticket, newest first, in one read.
     * Replies are not in this list, as on ClickUp; `listReplies` reads them.
     * Answers `{ paged, bad }` like the ClickUp tracker.
     */
    async listComments(task) {
      const out = await readTicket(task);
      if (!out.res.ok || !Array.isArray(out.json?.comments)) {
        return { paged: { complete: false, comments: [], failed: out, capped: false }, bad: out };
      }
      const comments = [];
      for (const c of out.json.comments) {
        const shaped = await commentFromRow(c);
        if (c.parent == null) comments.push(shaped);
      }
      comments.reverse();
      return { paged: { complete: true, comments, failed: null, capped: false }, bad: null };
    },

    postComment: (task, body) => postOn(task, body),

    async replyToComment(commentId, body) {
      const ticket = commentTicket.get(String(commentId));
      if (!ticket) return refused(404, `comment ${commentId} was not read in this run, so its ticket is unknown; read the ticket's comments first.`);
      return postOn(ticket, body, commentId);
    },

    /**
     * The ticket's attachments, oldest first, without their bytes:
     * `json.attachments` is `[{ id, name, type, size, addedBy, createdAt }]`.
     */
    async listAttachments(task) {
      const out = await call('GET', `${ticketPath(task)}/attachments`);
      if (!out.res.ok) return out;
      if (!Array.isArray(out.json?.attachments)) return refused(502, 'the tracker answered without an attachment list.');
      return withJson(out, { attachments: out.json.attachments });
    },

    /** One attachment's bytes: `{ res, bytes }`, with `bytes` a Buffer when `res.ok`. */
    downloadAttachment: (task, id) => download(`${ticketPath(task)}/attachments/${encodeURIComponent(String(id))}`),

    /**
     * The configured project's context documents, without their bytes:
     * `json.docs` is `[{ id, name, type, size, addedBy, createdAt }]`.
     */
    async listProjectDocs() {
      const out = await call('GET', `/projects/${encodeURIComponent(project)}/docs`);
      if (!out.res.ok) return out;
      if (!Array.isArray(out.json?.docs)) return refused(502, 'the tracker answered without a document list.');
      return withJson(out, { docs: out.json.docs });
    },

    /** The operator's newest renames, `json.examples` as `[{ ticket, from, to, at }]` (SP-827). */
    async listTitleExamples() {
      const out = await call('GET', '/title-examples');
      if (!out.res.ok) return out;
      if (!Array.isArray(out.json?.examples)) return refused(502, 'the tracker answered without a list of title examples.');
      return withJson(out, { examples: out.json.examples });
    },

    /** One context document's bytes: `{ res, bytes }`, with `bytes` a Buffer when `res.ok`. */
    downloadProjectDoc: (id) => download(`/projects/${encodeURIComponent(project)}/docs/${encodeURIComponent(String(id))}`),

    /** A comment's replies, oldest first, in ClickUp's `{ comments }` shape. */
    async listReplies(commentId) {
      const ticket = commentTicket.get(String(commentId));
      if (!ticket) return refused(404, `comment ${commentId} was not read in this run, so its ticket is unknown; read the ticket's comments first.`);
      const out = await readTicket(ticket);
      if (!out.res.ok || !Array.isArray(out.json?.comments)) return out;
      const replies = [];
      for (const c of out.json.comments) {
        if (String(c.parent) === String(commentId)) replies.push(await commentFromRow(c));
      }
      return withJson(out, { comments: replies });
    },
  };
}
