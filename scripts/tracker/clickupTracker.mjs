/**
 * clickupTracker.mjs — the ClickUp tracker: every ClickUp web address the
 * door uses, behind named methods (task 86bcrvz14). The door
 * (scripts/clickup.mjs) talks to a "tracker" object and never to ClickUp
 * directly, so a second tracker can stand behind the same commands later
 * (docs/TRACKER_MVP.md, "How the loops switch over without a rewrite").
 *
 * Moved out of the door unchanged: the request function, its timeout, the
 * 429 retry, the rate-limit bookkeeping and the machine stamp. Every method
 * answers the raw `{ res, json, text }` the door has always read, so its
 * guards, messages and exit codes stay exactly as they were, and the objects
 * in `json` are ClickUp-shaped, so `lib/` and `scripts/lib/` read them as
 * before. Nothing here decides what a failure means; that is the caller's.
 *
 * The token is handed in, never printed and never logged.
 */

import { stampCommentBody, isCommentPostPath, isMachineComment } from '../lib/machineComment.mjs';
import { commentsReadable } from '../lib/loopTrail.mjs';
import { pageComments } from '../../lib/commentPages.js';

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** A project's context documents are kept only by the tracker (docs/TRACKER_MVP.md, "Context Documents"). */
export const NO_CONTEXT_DOCS_ON_CLICKUP = 'Context documents are kept only in the tracker; this project\'s tickets are on ClickUp, where this door keeps none. Nothing was read or saved.';
export const NO_TITLE_EXAMPLES_ON_CLICKUP = 'title examples are kept only by the tracker; ClickUp has none to read.';

/** Files on a ticket are kept only by the tracker (docs/TRACKER_MVP.md, "Attachments"). */
export const NO_ATTACHMENTS_ON_CLICKUP = 'Attachments are kept only in the tracker; this project\'s tickets are on ClickUp, where this door reads no files. Nothing was saved.';
/** SP-349: which files each open pull request changes is kept only in the tracker. */
export const NO_USAGE_ON_CLICKUP = 'What each Claude run spent is kept only in the tracker (the API Usage report); this project\'s tickets are on ClickUp, where none is kept.';
export const NO_PR_FILES_ON_CLICKUP = 'Which files each open pull request changes is kept only in the tracker; this project\'s tickets are on ClickUp, where none is kept.';

/** An answer made here, not by ClickUp: this door has no way to do what was asked. */
function unsupported(message) {
  const json = { err: message };
  return { res: { ok: false, status: 501, headers: { get: () => null } }, json, text: JSON.stringify(json), unsupported: true };
}

function unreachable(err) {
  return { res: { ok: false, status: 0, headers: { get: () => null } }, json: null, text: `the request never reached ClickUp (${err?.message || err})` };
}

/** Is `target` (a URL) one of ClickUp's own hosts, or the API base's? */
/**
 * Whether a file download may carry the token: only to ClickUp's own hosts,
 * and only over https, so the token never travels in the clear.
 */
export function sendsToken(target, apiBase = 'https://api.clickup.com') {
  return target.protocol === 'https:' && clickupHost(target, apiBase);
}

export function clickupHost(target, apiBase = 'https://api.clickup.com') {
  const host = target.hostname.toLowerCase();
  let base = '';
  try { base = new URL(apiBase).hostname.toLowerCase(); } catch { base = ''; }
  if (base && host === base) return true;
  return ['clickup.com', 'clickup-attachments.com'].some((d) => host === d || host.endsWith(`.${d}`));
}

/**
 * `token` is the ClickUp API token. `apiBase` and `timeoutMs` default to
 * ClickUp itself and one minute (CLICKUP_API_BASE / CLICKUP_HTTP_TIMEOUT_MS
 * in the door's environment). `log` takes the retry notices and the limit
 * line; it is stderr in the door.
 */
/**
 * Every comment ClickUp hands back is under Dane's own id, so the readers'
 * one question, "was this written by a machine?" (`user.kind`, SP-26), is
 * answered here from the stamp this door writes on every comment it posts.
 * The tracker's door reads the same answer off the author's actor instead.
 */
function kindFromStamp(c) {
  if (!c || typeof c !== 'object' || !('comment_text' in c)) return c;
  const kind = isMachineComment(c.comment_text) ? 'machine' : 'human';
  return { ...c, user: { ...(c.user || {}), kind } };
}

export function withAuthorKind(json) {
  if (!json || typeof json !== 'object') return json;
  if (Array.isArray(json.comments)) return { ...json, comments: json.comments.map(kindFromStamp) };
  return json;
}

export function createClickupTracker({ token, apiBase, timeoutMs, log = console.error } = {}) {
  const API = apiBase || 'https://api.clickup.com';
  const HTTP_TIMEOUT_MS = Number(timeoutMs) || 60 * 1000;
  let requests = 0;
  const limits = { limit: null, remaining: null, reset: null };

  async function callOnce(method, path, body) {
    requests += 1;
    // THE ONE PLACE A MACHINE COMMENT IS MARKED. The loops post under Dane's own
    // seat, so a reader cannot tell their writing from his by author alone;
    // `withAuthorKind` turns this stamp back into `user.kind` on every read.
    // Only this door stamps: the tracker's records the author (SP-26).
    const sendBody = (method === 'POST' && isCommentPostPath(path)) ? stampCommentBody(body) : body;
    let res;
    try {
      res = await fetch(`${API}${path}`, {
        method,
        headers: { Authorization: token, 'Content-Type': 'application/json' },
        body: sendBody ? JSON.stringify(sendBody) : undefined,
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
    } catch (err) {
      return unreachable(err);
    }
    limits.limit = res.headers.get('x-ratelimit-limit') ?? limits.limit;
    limits.remaining = res.headers.get('x-ratelimit-remaining') ?? limits.remaining;
    limits.reset = res.headers.get('x-ratelimit-reset') ?? limits.reset;
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { res, json: withAuthorKind(json), text };
  }

  /** A 429 is ClickUp itself throttling; it clears within a minute and is safe to repeat. */
  async function call(method, path, body) {
    for (let attempt = 1; ; attempt += 1) {
      const out = await callOnce(method, path, body);
      if (out.res.status !== 429 || attempt >= 3) return out;
      const reset = Number(out.res.headers.get('x-ratelimit-reset'));
      const waitMs = Number.isFinite(reset) && reset > 0 ? Math.max(1000, reset * 1000 - Date.now()) : 15000;
      log(`  ClickUp rate limit (attempt ${attempt}) — waiting ${Math.round(waitMs / 1000)}s and trying again`);
      await sleep(Math.min(waitMs, 65000));
    }
  }

  /**
   * One trail read across every page (lib/commentPages.js): a ticket's
   * comments by default, or whatever `path` names (a comment's replies).
   * Answers `{ paged, bad }`: `bad` is the first response that was not a
   * readable comment list, or null.
   */
  async function pagedRead({ taskId, path, maxPages }) {
    let bad = null;
    const get = async (p) => {
      const out = await call('GET', p);
      const ok = out.res.ok && commentsReadable(out.json);
      if (!ok) bad = out;
      return { ok, json: out.json };
    };
    const paged = await pageComments({ get, taskId, ...(path ? { path } : {}), ...(maxPages ? { maxPages } : {}) });
    return { paged, bad };
  }

  return {
    name: 'clickup',

    /** The one line saying how much of ClickUp's per-minute budget is left. */
    reportLimits() {
      if (limits.limit == null && limits.remaining == null) return;
      log(`  ClickUp's own limit: ${limits.remaining ?? '?'} of ${limits.limit ?? '?'} left this minute (${requests} request(s) this run)`);
    },

    whoAmI: () => call('GET', '/api/v2/user'),
    listsInSpace: (space) => call('GET', `/api/v2/space/${space}/list?archived=false`),
    foldersInSpace: (space) => call('GET', `/api/v2/space/${space}/folder?archived=false`),

    /** One list's own record (its name, its statuses, ClickUp's `task_count`). */
    getList: (list) => call('GET', `/api/v2/list/${list}`),

    /** One page of a list's tasks; `json.last_page` says whether more follow.
     *  `markdown: true` adds `markdown_description` to each ticket;
     *  `archived: true` reads the archived tickets instead of the rest;
     *  `subtasks: true` lists subtasks too. */
    listTasksPage: (list, page, { includeClosed = false, markdown = false, archived = false, subtasks = false } = {}) =>
      call('GET', `/api/v2/list/${list}/task?archived=${archived ? 'true' : 'false'}${includeClosed ? '&include_closed=true' : ''}${subtasks ? '&subtasks=true' : ''}${markdown ? '&include_markdown_description=true' : ''}&page=${page}`),

    /** `markdown: true` adds `markdown_description` to the ticket. */
    getTask: (task, { markdown = false } = {}) =>
      call('GET', `/api/v2/task/${task}${markdown ? '?include_markdown_description=true' : ''}`),
    /** How long the ticket spent in each status (ClickUp's "Time in Status";
     *  a workspace without that ClickApp answers an error). */
    getTimeInStatus: (task) => call('GET', `/api/v2/task/${task}/time_in_status`),
    // ClickUp keeps per-status totals, not each move, so `stage-counts` has no
    // window to count on a ClickUp project (SP-206).
    // The pipeline controls live in the tracker's own data (SP-224); ClickUp keeps none.
    pipelineSettings: async () => unsupported('the pipeline controls are kept only in the tracker; this project\'s tickets are on ClickUp, where there are none to read.'),
    projectLanes: async () => unsupported('the pipeline controls are kept only in the tracker; this project\'s tickets are on ClickUp, where there are none to read.'),
    setProjectLanes: async () => unsupported('the pipeline controls are kept only in the tracker; this project\'s tickets are on ClickUp, where there is nothing to send its lanes to.'),
    allPipelineControls: async () => unsupported('the pipeline controls are kept only in the tracker; this project\'s tickets are on ClickUp, where there are none to read.'),
    // Spirality's releases are a record in the tracker (SP-265); ClickUp keeps none.
    healthReports: async () => unsupported('health reports are kept only in the tracker; this project\'s tickets are on ClickUp.'),
    clearHealth: async () => unsupported('health reports are kept only in the tracker; this project\'s tickets are on ClickUp.'),
    reportHealth: async () => unsupported('health reports are kept only in the tracker; this project\'s tickets are on ClickUp.'),
    releases: async () => unsupported('which Spirality release each project runs is kept only in the tracker; this project\'s tickets are on ClickUp.'),
    projectRelease: async () => unsupported('which Spirality release each project runs is kept only in the tracker; this project\'s tickets are on ClickUp.'),
    nameRelease: async () => unsupported('which Spirality release each project runs is kept only in the tracker; this project\'s tickets are on ClickUp.'),
    rollBackRelease: async () => unsupported('which Spirality release each project runs is kept only in the tracker; this project\'s tickets are on ClickUp.'),
    // Moving a ticket between projects is the tracker's; ClickUp's lists are not projects.
    moveTicket: async () => unsupported('moving a ticket into another project is done only in the tracker; this project\'s tickets are on ClickUp.'),
    ticketRecord: async () => unsupported('moving a ticket into another project is done only in the tracker; this project\'s tickets are on ClickUp.'),
    // The API usage report (SP-398) is the tracker's; ClickUp keeps none.
    listUsage: async () => unsupported(NO_USAGE_ON_CLICKUP),
    recordUsage: async () => unsupported(NO_USAGE_ON_CLICKUP),
    paidApiSpend: async () => unsupported(NO_USAGE_ON_CLICKUP),
    prFiles: async () => unsupported(NO_PR_FILES_ON_CLICKUP),
    recordPrFiles: async () => unsupported(NO_PR_FILES_ON_CLICKUP),
    forgetPrFiles: async () => unsupported(NO_PR_FILES_ON_CLICKUP),
    getStatusHistory: async () => unsupported('ClickUp keeps no move-by-move status history this door reads; stage-counts counts a window only on the tracker.'),
    createTask: (list, fields) => call('POST', `/api/v2/list/${list}/task`, fields),
    updateTask: (task, fields) => call('PUT', `/api/v2/task/${task}`, fields),
    setTag: (task, name, on) => call(on ? 'POST' : 'DELETE', `/api/v2/task/${task}/tag/${encodeURIComponent(name)}`),

    /**
     * Every comment on the ticket, newest first, across all pages
     * (lib/commentPages.js). Answers `{ paged, bad }`: `bad` is the first
     * response that was not a readable comment list, or null. `maxPages`
     * overrides the everyday page limit (an archive read passes
     * ARCHIVE_MAX_PAGES, SP-235).
     */
    async listComments(task, { maxPages } = {}) {
      return pagedRead({ taskId: task, maxPages });
    },
    postComment: (task, body) => call('POST', `/api/v2/task/${task}/comment`, body),
    replyToComment: (commentId, body) => call('POST', `/api/v2/comment/${commentId}/reply`, body),
    listReplies: (commentId) => call('GET', `/api/v2/comment/${commentId}/reply`),
    /**
     * Every reply to one comment, newest first, across all pages: ClickUp
     * pages replies 25 at a time, as it pages comments (SP-242). Answers
     * `{ paged, bad }`, as listComments does.
     */
    listAllReplies: (commentId, { maxPages } = {}) => pagedRead({ path: `/api/v2/comment/${commentId}/reply`, maxPages }),

    /**
     * The bytes of one file ClickUp gave a link to (a ticket's attachment).
     * Answers `{ res, bytes }`, `bytes` a Buffer (null when it did not come
     * back). The token goes only to ClickUp's own hosts and the API base,
     * never to a link that points anywhere else.
     */
    async fetchFile(url) {
      let target;
      try { target = new URL(url); } catch { return { ...unreachable(new Error(`not a web address: ${String(url).slice(0, 80)}`)), bytes: null }; }
      if (target.protocol !== 'https:' && target.protocol !== 'http:') {
        return { ...unreachable(new Error(`not a web address: ${target.protocol}`)), bytes: null };
      }
      requests += 1;
      const headers = sendsToken(target, API) ? { Authorization: token } : {};
      let res;
      try {
        res = await fetch(target, { headers, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
      } catch (err) {
        return { ...unreachable(err), bytes: null };
      }
      if (!res.ok) return { res, json: null, text: '', bytes: null };
      try {
        return { res, json: null, text: '', bytes: Buffer.from(await res.arrayBuffer()) };
      } catch (err) {
        return { ...unreachable(err), bytes: null };
      }
    },

    /** No request is made: the door says so, never "(none)". */
    listAttachments: async () => unsupported(NO_ATTACHMENTS_ON_CLICKUP),
    downloadAttachment: async () => unsupported(NO_ATTACHMENTS_ON_CLICKUP),
    listProjectDocs: async () => unsupported(NO_CONTEXT_DOCS_ON_CLICKUP),
    downloadProjectDoc: async () => unsupported(NO_CONTEXT_DOCS_ON_CLICKUP),
    listTitleExamples: async () => unsupported(NO_TITLE_EXAMPLES_ON_CLICKUP),
  };
}
