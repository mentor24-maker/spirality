/**
 * The tracker's store: the database that will hold tickets and comments once the loop
 * leaves ClickUp. Design: docs/TRACKER_MVP.md, "The data".
 *
 * Plain Node, no outside packages: the built-in `node:sqlite` (SQLite, a
 * database kept in one ordinary file). Nothing reads this yet; the API, the
 * page are later tickets; the importer (tracker/import.mjs) fills it.
 *
 * What the store enforces, and only this (the contract's own rules stay in
 * the package modules and the door):
 *
 *  - Statuses are exactly the eight in lib/loopStatuses.js. Anything else is
 *    refused, never stored.
 *  - A change may carry `ifStatus` and/or `ifVersion`. The comparison and the
 *    write happen inside ONE transaction that holds the write lock from its
 *    first read, so two claims of one ticket cannot both pass the check. The
 *    loser writes nothing and gets a "moved" refusal naming the current
 *    status and version. This is the atomic claim ClickUp never had: there
 *    the read and the write were two requests, with a gap between them.
 *  - `version` goes up by one on every change, and every changed field
 *    writes one `events` row in the same transaction. Callers never write
 *    events.
 *  - Comments are append-only. No function edits or deletes one, so the
 *    trail the loop reads can never shift under it. The one exception is
 *    deleteTicket: an unstarted ticket goes with its comments and events.
 *  - A ticket is never deleted once started. deleteTicket removes only a
 *    `Requested` or `Queued` one, checking the status inside the same
 *    transaction as the delete, so a claim at that moment either wins (the
 *    delete is refused) or loses (it finds no ticket), never half of each.
 *  - Ticket ids are the project's own prefix plus a number (`<PREFIX>-1`). The
 *    prefix lives on the project row; nothing here knows any project.
 *  - Imports (tracker/import.mjs, and nothing else) file a ticket or post a
 *    comment with its ORIGINAL time, and record the old id beside the new one
 *    in `imported_ids` in the same transaction. A ticket can therefore never
 *    exist without its map row, so a re-run cannot file it twice.
 *  - An actor's sign-in token is stored only as its SHA-256 hash. The token
 *    itself is handed back once, by issueToken, and never kept.
 *  - A project's owner is a person (a `human` actor), apart from its
 *    operator, who the loops hand tickets to. Its web address and logo are
 *    http(s) addresses, or nothing. Its GitHub repository is `owner/name`,
 *    or nothing; no loop reads it yet (they read each project's settings file).
 *  - A project's alert email (one `@` and a dot after it) and alert phone
 *    (international form, `+` then 8 to 15 digits, saved without the spaces,
 *    dashes and brackets a person types; a 10-digit US number, or 11 digits
 *    starting with 1, gets its `+1`) are where its hand-over alerts go,
 *    or nothing: the tracker's default address, and no texts.
 *  - A project's slug and ticket prefix never change once it is made: every
 *    ticket's id and its project link are built from them. updateProject
 *    changes its name, web address, logo, owner, repository, alert
 *    email and phone, and overview, nothing else.
 *  - A project's overview is its own words for its Overview page (Markdown,
 *    like a ticket's description), at most OVERVIEW_MAX characters, or
 *    nothing: empty or only spaces is saved as none.
 *  - A project is deleted only while it holds no tickets. deleteProject
 *    counts them inside the same transaction as the delete, so a ticket
 *    filed at that moment either lands first (the delete is refused) or
 *    finds no project, never a ticket left without one.
 *  - A stage's colour (the Settings page's pickers) is one of the eight
 *    statuses and a `#rrggbb` value, or no row at all. One set for the whole
 *    tracker, not one per project.
 *  - A project's pipeline controls (the Settings page's Pipeline Controls,
 *    tracker/pipelineControls.mjs) are one `pipeline_settings` row per
 *    control that differs from its default, and no row at all otherwise.
 *    Only the project's operator, signed in as a person, changes one: never
 *    a loop, never anyone else, checked in the same transaction as the
 *    write. Every change writes one `pipeline_setting_changes` row (old
 *    value, new value, who, when) in that transaction, and the value is read
 *    back before it returns. Setting a control to the value it already has
 *    writes nothing and logs nothing.
 *  - A project's own lanes (its config's `projectLanes`, which the tracker
 *    cannot read for itself) are one `project_lanes` row per lane, in the
 *    config's order, sent by the project's door (`project-lanes`) and
 *    checked with the config's own rule (lib/projectConfig.mjs). Each one
 *    gives the project a `paused.<lane>` control. Sending a list replaces
 *    the one kept, read back in the same transaction; a lane dropped from it
 *    takes its stored switch value with it (its change log stays).
 *  - A project's release (docs/INTEGRATION.md, "How a change reaches the projects") is a
 *    record, next to its pipeline controls: one `project_releases` row each
 *    time a release (`release-<n>`, lib/releases.mjs) is named for it, with
 *    who and when, never edited or removed while the project lives. The
 *    release it runs is the newest row; none at all means none named.
 *    The tracker's home project is never given one (its lanes always run
 *    `main`): the caller names it, and the store refuses it. Only the
 *    project's operator, as a person, or a loop names one, checked in the
 *    same transaction as the write, and the newest row is read back before
 *    it returns. Naming the release it already runs writes nothing.
 *  - Which files each open pull request changes is a record per pull
 *    request (`pr_files`, lib/prFiles.js): its ticket, repository, the
 *    branch's head commit when read and the sorted list of paths, replaced
 *    whole on every read and removed once it merges or closes. Only a loop
 *    (a machine sign-in) writes one, the ticket must be in the same project,
 *    and the row is read back before it returns. A list that is not a list
 *    of paths is refused, never stored as "no files".
 *  - A person's account is an email (unique, kept lower-case) and a password
 *    of at least 12 characters, stored only as a salted scrypt hash. A
 *    machine never holds an email, a password or a session: the loops keep
 *    their tokens.
 *  - A session token and an emailed link's token are stored only as their
 *    SHA-256 hash, like a sign-in token. Each is handed back once, by
 *    startSession or makeLink. A session lasts 30 days; a setup or invite
 *    link 7 days, a reset link 1 hour. A link is used once: the check and
 *    the use are one transaction, so two uses racing cannot both pass.
 *  - An email has at most one open invite (unused, unexpired), checked in
 *    the same transaction that makes it. A cancelled invite is deleted, so
 *    its link is refused as one the tracker never made.
 *  - A person has one of five roles (ROLES), each with a set of permissions
 *    (PERMISSIONS): ticket.create, ticket.edit and ticket.delete are
 *    enforced (canCreateTickets, canChangeTickets, canDeleteTickets), the
 *    rest recorded only. A person with no role row is
 *    a contributor; a machine has no role. A role changes only through
 *    setRole, which refuses anyone but an admin and a change that would leave
 *    no admin, checked in the same transaction as the write. While nobody is
 *    an admin, the project operators are made admins, so nobody is locked out.
 *  - A project's members are people (never a machine), one `project_members`
 *    row each, with who added them and when. A person who is not an admin
 *    sees only the projects they are a member of (projectsVisibleTo); an
 *    admin and every machine see them all.
 *    When the table is first made, every person becomes a member of every
 *    project, so nobody loses anything. A project's owner and operator (when
 *    a person) are always members: made so on every open, on createProject
 *    (with its creator) and when updateProject names a new owner, and
 *    removeMember refuses them. Only an admin adds or removes a member,
 *    checked in the same transaction as the write.
 *  - An attachment is a file kept on a ticket: its name, type, size, bytes,
 *    who added it and when, all in the `attachments` table, so the nightly
 *    backup (tracker/backup.mjs) holds it with no second folder to copy. It
 *    is at most MAX_ATTACHMENT bytes and is never empty. Its bytes are never
 *    edited. Its name may be changed (renameAttachment) and it may be
 *    removed on its own (removeAttachment); each writes an
 *    `attachment` event naming who did it (from the old name to the new, or
 *    to null for a removal). It also goes with its ticket, in deleteTicket.
 *  - A context document is a file kept on a project, not on one ticket (a
 *    brief, notes, a reference file): the same name, type, size, bytes,
 *    adder and time, the same limits and refusals, in the `project_docs`
 *    table, so the nightly backup holds it too. It is never edited; it is
 *    removed one at a time (removeProjectDoc), and a project that still
 *    holds any is not deleted (`has-docs`).
 *  - A topic is a key aspect of one project, mostly a feature: a
 *    name (required, at most MAX_TOPIC_NAME characters), a description
 *    (may be blank), who made it and when, in the `topics` table. A project
 *    has many topics; a topic belongs to exactly one project. They are
 *    added, listed, changed (changeTopic) and deleted (removeTopic, which
 *    takes the topic off every ticket carrying it, each with a `topics`
 *    event and a version step); a deleted project's topics go with it.
 *  - An API usage row is what one action that used the Claude
 *    plan's quota spent on one model: the project, when, the action (a lane
 *    pass such as `/loop-build`, or anything a person names), the model, the
 *    ticket it worked on (or none), and four token counts (input, output,
 *    cache write, cache read; whole numbers, 0 or more), in the `api_usage`
 *    table. The ticket is kept as its id and not checked against the
 *    tickets, so a ticket deleted or moved later never takes its spend with
 *    it. A row made from a Claude session carries the session id; one
 *    session records one row per model, never two (`usage-exists`), so
 *    recording a pass again cannot count it twice. Rows are added, listed,
 *    changed (changeUsage) and removed (removeUsage), each read back in the
 *    same transaction; a deleted project's rows go with it.
 *  - A ticket carries any number of its own project's topics, and a topic
 *    any number of tickets, in the `ticket_topics` link table.
 *    They change through changeTicket's `topics` (the whole new list of
 *    topic ids), with the same guards and version step as any other field,
 *    and one `topics` event naming the ids before and after. A topic from
 *    another project, or none at all, is refused (`bad-topic`) and nothing
 *    changes. A deleted ticket's links go with it.
 *  - A tag is a word on a ticket (its `tags` column). A project also keeps
 *    its own tag list in `project_tags` (a name, at most MAX_TAG_NAME
 *    characters, an optional description, who made it and when), so a tag
 *    can be made before any ticket carries it. listTags answers the saved
 *    tags and every tag in use on the project's tickets, each spelling once,
 *    with how many tickets carry it; addTag refuses a name already on that
 *    list in any case (`tag-exists`). renameTag and removeTag change or
 *    take a tag off every ticket of the project carrying it (each with a
 *    `tags` event and a version step) and off the saved list, in one
 *    transaction; a rename onto another tag's name is refused, never merged.
 *    Tickets still carry their tags as words, and a deleted project's saved
 *    tags go with it.
 */
import { readHealthReport } from '../lib/healthReport.mjs';
import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import loopStatuses from '../lib/loopStatuses.js';
import { checkControl, checkPair, ControlError, controlOf, withValues } from './pipelineControls.mjs';
import { projectLanesProblem } from '../lib/projectConfig.mjs';
import { isReleaseName, rollBackTarget } from '../lib/releases.mjs';
import { normalFiles } from '../lib/prFiles.js';
import { classValue, countsAsFinished } from '../lib/ticketClass.js';

const { DISPLAY, TERMINAL_STATUSES, PRIORITY_RANK, statusOf } = loopStatuses;

/** The eight statuses, lower-cased, as the store keeps them. */
const STATUSES = Object.freeze(Object.keys(DISPLAY));
const PRIORITIES = Object.freeze(Object.keys(PRIORITY_RANK));
const ACTOR_KINDS = Object.freeze(['human', 'machine']);
/**
 * What a delegate sign-in (a machine that acts for one person) may be allowed
 * to do: `read` (list tickets, read a ticket and its thread), `file` (file a
 * request, which always lands in Requested), `comment` and `setup` (read a
 * project's setup, save its answers and start its run; tracker/setup.mjs).
 * Nothing else, ever,
 * without a new entry here: the server's gate is an allow list.
 */
const DELEGATE_ACTIONS = Object.freeze(['read', 'file', 'comment', 'setup']);
const IMPORT_KINDS = Object.freeze(['ticket', 'comment', 'actor']);

/** How long a session lasts, and each kind of emailed link, in milliseconds. */
const HOUR = 60 * 60 * 1000;
const SESSION_LIFETIME = 30 * 24 * HOUR;
const LINK_LIFETIME = Object.freeze({ setup: 7 * 24 * HOUR, invite: 7 * 24 * HOUR, reset: HOUR });
const LINK_PURPOSES = Object.freeze(Object.keys(LINK_LIFETIME));
const MIN_PASSWORD = 12;

/** The largest file one attachment may be: 10 MB. The server refuses a bigger body before it reads it all. */
export const MAX_ATTACHMENT = 10 * 1024 * 1024;
/** The longest file name kept, in characters. */
const MAX_FILE_NAME = 255;
/** The longest a topic's name and description may be, in characters. */
export const MAX_TOPIC_NAME = 200;
export const MAX_TOPIC_DESCRIPTION = 5000;
/** The longest a saved tag's name and description may be, in characters. */
export const MAX_TAG_NAME = 100;
export const MAX_TAG_DESCRIPTION = 5000;

/**
 * Tags in the page's order: alphabetical with case aside, and two that differ
 * only in case in a fixed order (the List view's Add Tag dropdown, render.mjs
 * projectTags).
 */
function byTagName(a, b) {
  return a.localeCompare(b, undefined, { sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0);
}

/** The statuses a ticket may be deleted from: nobody has started it yet. */
const DELETABLE = Object.freeze(['requested', 'queued']);

/** The ticket fields a change may touch, and their column names. */
const CHANGEABLE = Object.freeze({
  name: 'name',
  description: 'description',
  status: 'status',
  priority: 'priority',
  tags: 'tags',
  assignee: 'assignee',
  loopNote: 'loop_note',
  type: 'type',
  startedBy: 'started_by',
  outcome: 'outcome',
});

const SCHEMA = `
CREATE TABLE IF NOT EXISTS actors (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT NOT NULL CHECK (kind IN ('human', 'machine')),
  name        TEXT NOT NULL,
  token_hash  TEXT,
  email       TEXT,
  password_hash TEXT,
  site_url    TEXT,
  acts_for    INTEGER REFERENCES actors(id),
  allowed     TEXT
);
CREATE TABLE IF NOT EXISTS projects (
  slug        TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  prefix      TEXT NOT NULL UNIQUE,
  operator    INTEGER REFERENCES actors(id),
  next_number INTEGER NOT NULL DEFAULT 1,
  url         TEXT,
  logo        TEXT,
  owner       INTEGER REFERENCES actors(id),
  repo        TEXT,
  alert_email TEXT,
  alert_phone TEXT,
  overview    TEXT,
  handover_email INTEGER NOT NULL DEFAULT 0,
  supabase_url TEXT
);
CREATE TABLE IF NOT EXISTS tickets (
  id          TEXT PRIMARY KEY,
  project     TEXT NOT NULL REFERENCES projects(slug),
  number      INTEGER NOT NULL,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL,
  priority    TEXT,
  tags        TEXT NOT NULL DEFAULT '[]',
  assignee    INTEGER REFERENCES actors(id),
  loop_note   TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  version     INTEGER NOT NULL DEFAULT 1,
  place       INTEGER,
  type        TEXT,
  started_by  TEXT,
  outcome     TEXT,
  suggest_run    INTEGER,
  suggest_at     TEXT,
  suggest_places TEXT,
  UNIQUE (project, number)
);
CREATE TABLE IF NOT EXISTS comments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket      TEXT NOT NULL REFERENCES tickets(id),
  parent      INTEGER REFERENCES comments(id),
  author      INTEGER NOT NULL REFERENCES actors(id),
  body        TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket      TEXT NOT NULL REFERENCES tickets(id),
  actor       INTEGER NOT NULL REFERENCES actors(id),
  field       TEXT NOT NULL,
  from_value  TEXT,
  to_value    TEXT,
  at          TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS imported_ids (
  source      TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('ticket', 'comment', 'actor')),
  source_id   TEXT NOT NULL,
  new_id      TEXT NOT NULL,
  PRIMARY KEY (source, kind, source_id)
);
CREATE TABLE IF NOT EXISTS moved_ids (
  old_id      TEXT PRIMARY KEY,
  new_id      TEXT NOT NULL,
  from_project TEXT NOT NULL,
  to_project  TEXT NOT NULL,
  actor       INTEGER NOT NULL REFERENCES actors(id),
  at          TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS stage_colours (
  status      TEXT PRIMARY KEY,
  colour      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS monthly_costs (
  month       TEXT PRIMARY KEY,
  amount      REAL NOT NULL,
  copied      INTEGER NOT NULL DEFAULT 0,
  at          TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS day_annotations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project     TEXT,
  date        TEXT NOT NULL,
  body        TEXT NOT NULL,
  author      INTEGER NOT NULL REFERENCES actors(id),
  at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS day_annotations_date ON day_annotations (date);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT PRIMARY KEY,
  actor       INTEGER NOT NULL REFERENCES actors(id),
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS account_links (
  token_hash  TEXT PRIMARY KEY,
  purpose     TEXT NOT NULL CHECK (purpose IN ('setup', 'invite', 'reset')),
  email       TEXT NOT NULL,
  actor       INTEGER REFERENCES actors(id),
  made_by     INTEGER NOT NULL REFERENCES actors(id),
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  used_at     TEXT
);
CREATE TABLE IF NOT EXISTS attachments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket      TEXT NOT NULL REFERENCES tickets(id),
  name        TEXT NOT NULL,
  type        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  bytes       BLOB NOT NULL,
  added_by    INTEGER NOT NULL REFERENCES actors(id),
  created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_docs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project     TEXT NOT NULL REFERENCES projects(slug),
  name        TEXT NOT NULL,
  type        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  bytes       BLOB NOT NULL,
  added_by    INTEGER NOT NULL REFERENCES actors(id),
  created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS topics (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project     TEXT NOT NULL REFERENCES projects(slug),
  name        TEXT NOT NULL,
  description TEXT NOT NULL,
  created_by  INTEGER NOT NULL REFERENCES actors(id),
  created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ticket_topics (
  ticket      TEXT NOT NULL REFERENCES tickets(id),
  topic       INTEGER NOT NULL REFERENCES topics(id),
  PRIMARY KEY (ticket, topic)
);
CREATE TABLE IF NOT EXISTS project_tags (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project     TEXT NOT NULL REFERENCES projects(slug),
  name        TEXT NOT NULL,
  description TEXT NOT NULL,
  created_by  INTEGER NOT NULL REFERENCES actors(id),
  created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS api_usage (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  project      TEXT NOT NULL REFERENCES projects(slug),
  at           TEXT NOT NULL,
  action       TEXT NOT NULL,
  model        TEXT NOT NULL,
  ticket       TEXT,
  input        INTEGER NOT NULL,
  output       INTEGER NOT NULL,
  cache_write  INTEGER NOT NULL,
  cache_read   INTEGER NOT NULL,
  session      TEXT,
  account      TEXT,
  created_by   INTEGER NOT NULL REFERENCES actors(id),
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS api_usage_by_project ON api_usage (project, at);
CREATE UNIQUE INDEX IF NOT EXISTS api_usage_by_session ON api_usage (project, session, model) WHERE session IS NOT NULL;
CREATE TABLE IF NOT EXISTS ai_accounts (
  name         TEXT PRIMARY KEY,
  label        TEXT NOT NULL DEFAULT '',
  note         TEXT NOT NULL DEFAULT '',
  signed_in_at TEXT,
  usage        TEXT
);
CREATE TABLE IF NOT EXISTS roles (
  name        TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  position    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS permissions (
  name        TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  position    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS role_permissions (
  role        TEXT NOT NULL REFERENCES roles(name),
  permission  TEXT NOT NULL REFERENCES permissions(name),
  PRIMARY KEY (role, permission)
);
CREATE TABLE IF NOT EXISTS user_roles (
  actor       INTEGER PRIMARY KEY REFERENCES actors(id),
  role        TEXT NOT NULL REFERENCES roles(name),
  set_by      INTEGER REFERENCES actors(id),
  set_at      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_members (
  project     TEXT NOT NULL REFERENCES projects(slug),
  actor       INTEGER NOT NULL REFERENCES actors(id),
  added_by    INTEGER REFERENCES actors(id),
  added_at    TEXT NOT NULL,
  PRIMARY KEY (project, actor)
);
CREATE TABLE IF NOT EXISTS seen_marks (
  actor       INTEGER NOT NULL REFERENCES actors(id),
  ticket      TEXT NOT NULL REFERENCES tickets(id),
  comment     INTEGER NOT NULL,
  at          TEXT NOT NULL,
  PRIMARY KEY (actor, ticket)
);
CREATE TABLE IF NOT EXISTS pipeline_settings (
  project     TEXT NOT NULL REFERENCES projects(slug),
  setting     TEXT NOT NULL,
  value       TEXT NOT NULL,
  PRIMARY KEY (project, setting)
);
CREATE TABLE IF NOT EXISTS pipeline_setting_changes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project     TEXT NOT NULL REFERENCES projects(slug),
  setting     TEXT NOT NULL,
  from_value  TEXT NOT NULL,
  to_value    TEXT NOT NULL,
  actor       INTEGER NOT NULL REFERENCES actors(id),
  at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS pipeline_setting_changes_by_project ON pipeline_setting_changes (project, id);
CREATE TABLE IF NOT EXISTS project_lanes (
  project     TEXT NOT NULL REFERENCES projects(slug),
  lane        TEXT NOT NULL,
  position    INTEGER NOT NULL,
  PRIMARY KEY (project, lane)
);
CREATE TABLE IF NOT EXISTS project_releases (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project     TEXT NOT NULL REFERENCES projects(slug),
  release     TEXT NOT NULL,
  actor       INTEGER NOT NULL REFERENCES actors(id),
  at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS project_releases_by_project ON project_releases (project, id);
CREATE TABLE IF NOT EXISTS pr_files (
  project     TEXT NOT NULL REFERENCES projects(slug),
  number      INTEGER NOT NULL,
  ticket      TEXT NOT NULL REFERENCES tickets(id),
  repo        TEXT NOT NULL,
  head        TEXT,
  files       TEXT NOT NULL,
  actor       INTEGER NOT NULL REFERENCES actors(id),
  read_at     TEXT NOT NULL,
  PRIMARY KEY (project, number)
);
CREATE INDEX IF NOT EXISTS pr_files_by_ticket ON pr_files (ticket);
CREATE TABLE IF NOT EXISTS health_reports (
  project     TEXT NOT NULL REFERENCES projects(slug),
  check_name  TEXT NOT NULL,
  state       TEXT NOT NULL,
  note        TEXT NOT NULL,
  every       INTEGER NOT NULL,
  actor       INTEGER NOT NULL REFERENCES actors(id),
  at          TEXT NOT NULL,
  ok_at       TEXT,
  PRIMARY KEY (project, check_name)
);
CREATE TABLE IF NOT EXISTS production_sql_texts (
  project     TEXT PRIMARY KEY REFERENCES projects(slug),
  day         TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sql_marks (
  project     TEXT NOT NULL REFERENCES projects(slug),
  path        TEXT NOT NULL,
  mark        TEXT NOT NULL,
  card        INTEGER NOT NULL,
  actor       INTEGER NOT NULL REFERENCES actors(id),
  at          TEXT NOT NULL,
  PRIMARY KEY (project, path)
);
CREATE TABLE IF NOT EXISTS next_suggestion_runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project     TEXT NOT NULL REFERENCES projects(slug),
  state       TEXT NOT NULL,
  suggestions TEXT,
  message     TEXT,
  at          TEXT NOT NULL,
  type        TEXT,
  guidance    TEXT,
  shape       TEXT,
  left_out    TEXT,
  filed       TEXT
);
CREATE TABLE IF NOT EXISTS progress_reports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project     TEXT NOT NULL REFERENCES projects(slug),
  week        TEXT NOT NULL,
  title       TEXT NOT NULL,
  body        TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  UNIQUE (project, week)
);
CREATE TABLE IF NOT EXISTS top_developments (
  report        INTEGER PRIMARY KEY REFERENCES progress_reports(id),
  project       TEXT NOT NULL REFERENCES projects(slug),
  developments  TEXT NOT NULL,
  summary       TEXT NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS weekly_digests (
  project     TEXT NOT NULL REFERENCES projects(slug),
  week        TEXT NOT NULL,
  sent_at     TEXT NOT NULL,
  PRIMARY KEY (project, week)
);
CREATE INDEX IF NOT EXISTS next_suggestion_runs_by_project ON next_suggestion_runs (project, id);
CREATE INDEX IF NOT EXISTS project_members_by_actor ON project_members (actor, project);
CREATE INDEX IF NOT EXISTS attachments_by_ticket ON attachments (ticket, id);
CREATE INDEX IF NOT EXISTS project_docs_by_project ON project_docs (project, id);
CREATE INDEX IF NOT EXISTS topics_by_project ON topics (project, id);
CREATE INDEX IF NOT EXISTS ticket_topics_by_topic ON ticket_topics (topic, ticket);
CREATE INDEX IF NOT EXISTS project_tags_by_project ON project_tags (project, id);
CREATE UNIQUE INDEX IF NOT EXISTS actors_by_token ON actors (token_hash);
CREATE UNIQUE INDEX IF NOT EXISTS actors_by_email ON actors (email);
CREATE INDEX IF NOT EXISTS sessions_by_actor ON sessions (actor);
CREATE INDEX IF NOT EXISTS tickets_by_project ON tickets (project, status);
CREATE INDEX IF NOT EXISTS comments_by_ticket ON comments (ticket, id);
CREATE INDEX IF NOT EXISTS events_by_ticket ON events (ticket, id);
`;

/** A progress_reports row as the store answers it. */
const progressReportFromRow = (r) => ({ id: num(r.id), project: r.project, week: r.week, title: r.title, body: r.body, createdAt: r.created_at });

/** A refusal or a bad input, with a `code` a caller can branch on. */
export class StoreError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'StoreError';
    this.code = code;
  }
}

/** The one spelling of a status the store keeps, or a thrown refusal. */
function canonicalStatus(status) {
  const s = statusOf(String(status ?? ''));
  if (!STATUSES.includes(s)) {
    throw new StoreError('unknown-status', `"${status}" is not one of the eight statuses: ${Object.values(DISPLAY).join(', ')}.`);
  }
  return s;
}

/** A stage colour as the store keeps it: `#rrggbb`, lower-cased; null clears it. */
function canonicalColour(colour, status) {
  if (colour === null) return null;
  if (typeof colour !== 'string' || !/^#[0-9a-f]{6}$/i.test(colour)) {
    throw new StoreError('bad-colour', `the colour for ${DISPLAY[status]} must be #rrggbb (like #2b9cf2), not "${colour}".`);
  }
  return colour.toLowerCase();
}

/** The first month a monthly cost may be set for. */
export const MONTHLY_COST_FIRST = '2026-09';

/** The most a month's cost may be, in dollars. */
const MONTHLY_COST_MAX = 1_000_000;
/** The longest a Tasks by Day annotation may be, in characters. */
const ANNOTATION_MAX = 2000;

/** The Mountain-time calendar month ('YYYY-MM') an instant falls in. */
function mountainMonth(at) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Denver', year: 'numeric', month: '2-digit' })
    .formatToParts(new Date(at)).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}`;
}

/** The month after 'YYYY-MM'. */
function monthAfter(month) {
  const [y, m] = month.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

/** A type, a starter or an ending as kept (lib/ticketClass.js), null for none, or a thrown refusal. */
function canonicalClass(field, value) {
  const read = classValue(field, value);
  if (read.problem) throw new StoreError(`unknown-${field === 'startedBy' ? 'started-by' : field}`, read.problem);
  return read.value;
}

/** Only a closed ticket has an ending: an open one with one is refused, nothing saved. */
function requireClosedForOutcome(outcome, status, id = 'a ticket') {
  if (outcome != null && !TERMINAL_STATUSES.includes(status)) {
    throw new StoreError('outcome-on-open', `only a closed ticket has an ending; ${id} is ${DISPLAY[status] ?? status}, so it cannot end "${outcome}". Nothing was saved.`);
  }
}

function canonicalPriority(priority) {
  if (priority == null) return null;
  const p = String(priority).trim().toLowerCase();
  if (!PRIORITIES.includes(p)) {
    throw new StoreError('unknown-priority', `"${priority}" is not a priority: ${PRIORITIES.join(', ')}.`);
  }
  return p;
}

/**
 * A ticket's new topics as sent: a list of topic ids (whole numbers above
 * 0), each kept once, smallest first. Whether each is a topic of the
 * ticket's project is checked in the write's transaction.
 */
function canonicalTopicIds(topics) {
  if (!Array.isArray(topics) || topics.some((t) => !Number.isInteger(t) || t < 1)) {
    throw new StoreError('bad-topics', "a ticket's topics are a list of topic ids (whole numbers); nothing was saved.");
  }
  return [...new Set(topics)].sort((a, b) => a - b);
}

function canonicalTags(tags) {
  if (!Array.isArray(tags) || tags.some((t) => typeof t !== 'string')) {
    throw new StoreError('bad-tags', 'tags must be an array of strings.');
  }
  return JSON.stringify(tags);
}

/** An original timestamp handed to an import: a valid date, kept as ISO text. */
function requireTime(value, what) {
  const d = new Date(value);
  if (value == null || value === '' || Number.isNaN(d.getTime())) {
    throw new StoreError('bad-time', `${what} must be a date, not "${value}".`);
  }
  return d.toISOString();
}

function requireImportKey(source, kind, sourceId) {
  requireText(source, "an import's source");
  if (!IMPORT_KINDS.includes(kind)) {
    throw new StoreError('bad-import', `an imported id's kind is ${IMPORT_KINDS.join(', ')}, not "${kind}".`);
  }
  requireText(sourceId == null ? sourceId : String(sourceId), "an import's source id");
  return [source, kind, String(sourceId)];
}

function requireText(value, what) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new StoreError('missing', `${what} is required.`);
  }
  return value;
}

/** A token's SHA-256, as hex: the only form a token is ever stored in. */
function hashToken(token) {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** An email as the store keeps it: trimmed and lower-cased, or a thrown refusal. */
function canonicalEmail(email) {
  const e = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) {
    throw new StoreError('bad-email', `"${email}" is not an email address.`);
  }
  return e;
}

function requirePassword(password) {
  if (typeof password !== 'string' || [...password].length < MIN_PASSWORD) {
    throw new StoreError('weak-password', `a password must be at least ${MIN_PASSWORD} characters.`);
  }
  return password;
}

/** scrypt's settings, kept in the stored hash so they can rise later without breaking old ones. */
const SCRYPT = Object.freeze({ N: 16384, r: 8, p: 1, length: 64 });

/** A password as it is stored: `scrypt$N$r$p$<salt>$<hash>`, a fresh random salt each time. */
function hashPassword(password) {
  const salt = randomBytes(16);
  const { N, r, p, length } = SCRYPT;
  const hash = scryptSync(password, salt, length, { N, r, p });
  return ['scrypt', N, r, p, salt.toString('base64url'), hash.toString('base64url')].join('$');
}

/** Whether `password` matches a stored hash, compared in constant time. */
function passwordMatches(password, stored) {
  const parts = String(stored ?? '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, salt, hash] = parts;
  const expected = Buffer.from(hash, 'base64url');
  const actual = scryptSync(String(password), Buffer.from(salt, 'base64url'), expected.length, { N: Number(N), r: Number(r), p: Number(p) });
  return timingSafeEqual(actual, expected);
}

/**
 * `passwordMatches` without blocking: the slow scrypt runs on Node's worker
 * threads, so the tracker keeps answering other calls while a sign-in is
 * checked. The same answer, the same settings, the same constant-time compare.
 */
function passwordMatchesAsync(password, stored) {
  const parts = String(stored ?? '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return Promise.resolve(false);
  const [, N, r, p, salt, hash] = parts;
  const expected = Buffer.from(hash, 'base64url');
  return new Promise((resolve, reject) => {
    scrypt(String(password), Buffer.from(salt, 'base64url'), expected.length, { N: Number(N), r: Number(r), p: Number(p) }, (err, actual) => {
      if (err) reject(err);
      else resolve(timingSafeEqual(actual, expected));
    });
  });
}

/** A stored hash nobody's password matches: checked against for an unknown email, so it takes as long as a known one. */
const NOBODY = hashPassword(randomBytes(32).toString('base64url'));

/** SQLite hands integers back as numbers; keep ids plain numbers. */
const num = (v) => (v == null ? null : Number(v));

/** The project fields updateProject may change; the slug and prefix never do. */
const PROJECT_CHANGEABLE = Object.freeze(['name', 'url', 'logo', 'owner', 'repo', 'alertEmail', 'alertPhone', 'overview', 'handOverEmail', 'supabaseUrl']);

/** The columns an actor gained after the first databases were made. */
const LATER_ACTOR_COLUMNS = Object.freeze({ token_hash: 'TEXT', email: 'TEXT', password_hash: 'TEXT', site_url: 'TEXT', acts_for: 'INTEGER REFERENCES actors(id)', allowed: 'TEXT' });

/**
 * An outside site's page address, as a site actor holds it: https, or plain
 * http only for a page on this same computer (`http://localhost…`, for
 * trying a site out). Answers the address trimmed, or throws `bad-site-url`.
 */
export function checkSiteUrl(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  let url = null;
  try { url = new URL(text); } catch { url = null; }
  const local = url && url.protocol === 'http:' && url.hostname === 'localhost';
  if (!url || !(url.protocol === 'https:' || local) || url.username || url.password || url.hash) {
    throw new StoreError('bad-site-url', `a site's page address is https:// (or http://localhost for trying it out), with no #part, not "${text}".`);
  }
  return text;
}

/**
 * The columns a project gained after the first databases were made, and their
 * types. `handover_email` is its Hand-Over Email switch, off (0) for every
 * project until its Edit Project page turns it on (Dane, 2026-12-01: he reads
 * the list, not the email).
 */
const LATER_PROJECT_COLUMNS = Object.freeze({ url: 'TEXT', logo: 'TEXT', owner: 'INTEGER REFERENCES actors(id)', repo: 'TEXT', alert_email: 'TEXT', alert_phone: 'TEXT', overview: 'TEXT', handover_email: 'INTEGER NOT NULL DEFAULT 0', supabase_url: 'TEXT' });

/**
 * The columns a ticket gained after the first databases were made. `place`
 * is its place in its queue (1, 2, 3 ...), empty for none: the order rule is
 * priority, then place, then oldest (docs/LOOP_CONTRACT.md, "The claim order").
 */
const LATER_TICKET_COLUMNS = Object.freeze({ place: 'INTEGER', type: 'TEXT', started_by: 'TEXT', outcome: 'TEXT', suggest_run: 'INTEGER', suggest_at: 'TEXT', suggest_places: 'TEXT' });

/** How many finished next-tasks runs a project keeps; the oldest beyond this is dropped. */
export const KEPT_SUGGEST_RUNS = 50;

/**
 * The five roles, in the order the Users page lists them, each with its
 * plain-words description: the model docs/TRACKER_MVP.md, "Roles and
 * permissions", says where it was borrowed from (the model, not the code). A person with no role
 * row is a contributor, what everyone was before roles existed.
 */
export const ROLES = Object.freeze([
  Object.freeze({ name: 'admin', description: 'Runs the tracker: changes users\' roles, and may do everything on tickets.' }),
  Object.freeze({ name: 'editor', description: 'Reads, adds, changes and deletes tickets.' }),
  Object.freeze({ name: 'contributor', description: 'Reads every ticket, adds tickets and changes them.' }),
  Object.freeze({ name: 'reviewer', description: 'Reads every ticket, to review the work.' }),
  Object.freeze({ name: 'viewer', description: 'Reads every ticket.' }),
]);
const ROLE_NAMES = Object.freeze(ROLES.map((r) => r.name));
/** The role a person with no row reads as. */
export const DEFAULT_ROLE = 'contributor';

/** What a role may be allowed to do, each with the words the Users page heads its column with. A new permission is a new row here. */
export const PERMISSIONS = Object.freeze([
  Object.freeze({ name: 'user.read', description: 'See Users' }),
  Object.freeze({ name: 'user.edit', description: 'Change Roles' }),
  Object.freeze({ name: 'ticket.read', description: 'Read Tickets' }),
  Object.freeze({ name: 'ticket.create', description: 'Add Tickets' }),
  Object.freeze({ name: 'ticket.edit', description: 'Change Tickets' }),
  Object.freeze({ name: 'ticket.delete', description: 'Delete Tickets' }),
]);

/** Which role has which permission. The ticket ones are enforced (canCreateTickets, canChangeTickets, canDeleteTickets); the rest are recorded only. */
const ROLE_PERMISSIONS = Object.freeze({
  admin: ['user.read', 'user.edit', 'ticket.read', 'ticket.create', 'ticket.edit', 'ticket.delete'],
  editor: ['user.read', 'ticket.read', 'ticket.create', 'ticket.edit', 'ticket.delete'],
  contributor: ['user.read', 'ticket.read', 'ticket.create', 'ticket.edit'],
  reviewer: ['user.read', 'ticket.read'],
  viewer: ['user.read', 'ticket.read'],
});

/** An optional web address: null for none, an http(s) address, or a thrown refusal. */
function optionalAddress(value, what) {
  if (value == null || value === '') return null;
  if (typeof value === 'string') {
    try {
      const u = new URL(value);
      if ((u.protocol === 'http:' || u.protocol === 'https:') && value === value.trim()) return value;
    } catch { /* refused below */ }
  }
  throw new StoreError('bad-address', `${what} must be a web address starting http:// or https://, not "${value}".`);
}

/**
 * A project's Supabase address : a dashboard page of one project,
 * `https://supabase.com/dashboard/project/<ref>` (with a page after it, such
 * as `/sql/new`, if wanted), nothing else. No password, no #part. Answers the
 * address, or null for none; anything else throws `bad-supabase-address`.
 */
function optionalSupabaseAddress(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'string' && value === value.trim()) {
    try {
      const u = new URL(value);
      if (u.protocol === 'https:' && u.hostname === 'supabase.com' && !u.port && !u.username && !u.password && !u.hash
        && /^\/dashboard\/project\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_./-]*)?$/.test(u.pathname) && !u.pathname.includes('..')) return value;
    } catch { /* refused below */ }
  }
  throw new StoreError('bad-supabase-address', `a project's Supabase address is a dashboard page of one project, https://supabase.com/dashboard/project/<project>, not "${value}".`);
}

/** A GitHub repository's owner and name, each GitHub's own characters. */
const REPO = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/;

/**
 * An optional GitHub repository: null for none, `owner/name` (its
 * https://github.com/owner/name address is taken as the same, saved as
 * `owner/name`), or a thrown refusal.
 */
function optionalRepo(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'string') {
    const short = value.replace(/^https:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/$/, '');
    const m = REPO.exec(short);
    if (m && m[2] !== '.' && m[2] !== '..') return short;
  }
  throw new StoreError('bad-repo', `a project's GitHub repository is owner/name, like my-org/my-app, or its https://github.com/ address, not "${value}".`);
}

/** An email address as the alert box takes it: one `@`, something before it, and a dot after it. */
const ALERT_EMAIL = /^[^\s@]+@[^\s@.][^\s@]*\.[^\s@]*[^\s@.]$/;

/** An optional alert email: null for none, the address, or a thrown refusal naming the field. */
function optionalAlertEmail(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'string' && ALERT_EMAIL.test(value.trim())) return value.trim();
  throw new StoreError('bad-alert-email', `the alert email must be an address like name@example.com: one @ and a dot after it, not "${value}".`);
}

/** The country code a phone number typed without one is given: the US and Canada's. */
const HOME_COUNTRY_CODE = '1';

/**
 * A phone number as a person types it, in international form (`+` then 8 to
 * 15 digits), or null when it is not one. The spaces, dashes, dots and
 * brackets are taken out first. A 10-digit number is a US one and gets
 * `+1`; 11 digits starting with 1 is a US one typed with its 1 and gets the
 * `+`. Any other number needs its own `+` and country code.
 */
export function normalizePhone(value) {
  if (typeof value !== 'string') return null;
  const bare = value.replace(/[\s\-.()[\]]/g, '');
  if (/^\+\d{8,15}$/.test(bare)) return bare;
  if (/^\d{10}$/.test(bare)) return `+${HOME_COUNTRY_CODE}${bare}`;
  if (new RegExp(`^${HOME_COUNTRY_CODE}\\d{10}$`).test(bare)) return `+${bare}`;
  return null;
}

/** An optional alert phone: null for none, the number in international form, or a thrown refusal naming the field. */
function optionalAlertPhone(value) {
  if (value == null || (typeof value === 'string' && value.replace(/[\s\-.()[\]]/g, '') === '')) return null;
  const phone = normalizePhone(value);
  if (phone) return phone;
  throw new StoreError('bad-alert-phone', `the alert phone must be a 10-digit US number, like 801 555 0123, or in international form, a + then 8 to 15 digits, like +44 20 7946 0000, not "${value}".`);
}

/** The longest overview a project may hold, in characters: a page of text, not a document store. */
export const OVERVIEW_MAX = 20000;

/**
 * A project's overview as saved: its text as typed, or null when it is
 * missing, empty or only spaces. Anything but text, or more than
 * OVERVIEW_MAX characters, throws `bad-overview`.
 */
/** The Hand-Over Email switch: true or false, nothing else. */
function requireSwitch(value) {
  if (typeof value !== 'boolean') throw new StoreError('bad-handover-email', `a project's hand-over email switch is true or false, not "${value}".`);
  return value;
}

function optionalOverview(value) {
  if (value == null) return null;
  if (typeof value !== 'string') throw new StoreError('bad-overview', "a project's overview is text.");
  if (value.trim() === '') return null;
  if (value.length > OVERVIEW_MAX) {
    throw new StoreError('bad-overview', `a project's overview is at most ${OVERVIEW_MAX} characters; this one is ${value.length}.`);
  }
  return value;
}

function projectFromRow(row) {
  if (!row) return null;
  return {
    slug: row.slug, name: row.name, prefix: row.prefix, operator: num(row.operator),
    url: row.url, logo: row.logo, owner: num(row.owner), repo: row.repo,
    alertEmail: row.alert_email ?? null, alertPhone: row.alert_phone ?? null,
    overview: row.overview ?? null,
    handOverEmail: Number(row.handover_email) === 1,
    supabaseUrl: row.supabase_url ?? null,
  };
}

/** The tables whose rows belong to one ticket and go with it when it moves to another project. */
const MOVED_WITH_TICKET = Object.freeze(['comments', 'events', 'attachments', 'seen_marks', 'pr_files']);

function ticketFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    project: row.project,
    number: num(row.number),
    name: row.name,
    description: row.description,
    status: row.status,
    priority: row.priority,
    tags: JSON.parse(row.tags),
    assignee: num(row.assignee),
    loopNote: row.loop_note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: num(row.version),
    place: num(row.place ?? null),
    type: row.type ?? null,
    startedBy: row.started_by ?? null,
    outcome: row.outcome ?? null,
    // Only a ticket filed from a Suggest Next Tasks run carries this.
    ...(row.suggest_run == null ? {} : { suggestion: { run: num(row.suggest_run), at: row.suggest_at, places: JSON.parse(row.suggest_places) } }),
  };
}

/** One kept next-tasks run, in the shape nextSuggestions answers. */
function suggestRunFromRow(r) {
  const answer = r.suggestions == null ? null : JSON.parse(r.suggestions);
  const map = r.shape === 'map';
  return { id: num(r.id), state: r.state, suggestions: map ? null : answer, message: r.message, at: r.at, ...(r.type ? { type: r.type } : {}), ...(r.guidance ? { guidance: r.guidance } : {}), ...(r.left_out ? { leaveOutOperator: true } : {}), ...(map ? { shape: 'map', ...(answer ? { map: answer } : {}) } : {}) };
}

function commentFromRow(row) {
  return {
    id: num(row.id),
    ticket: row.ticket,
    parent: num(row.parent),
    author: num(row.author),
    body: row.body,
    createdAt: row.created_at,
  };
}

/** One pull request's changed files as kept (`pr_files`). */
function prFilesFromRow(row) {
  return {
    project: row.project,
    number: num(row.number),
    ticket: row.ticket,
    repo: row.repo,
    head: row.head ?? null,
    files: JSON.parse(row.files),
    actor: num(row.actor),
    readAt: row.read_at,
  };
}

/** An attachment as listed: everything but its bytes. */
function attachmentFromRow(row) {
  return {
    id: num(row.id),
    ticket: row.ticket,
    name: row.name,
    type: row.type,
    size: num(row.size),
    addedBy: num(row.added_by),
    createdAt: row.created_at,
  };
}

/**
 * A file name fit to keep: the last part of any path a browser sent, with
 * control characters and the quote a download header would trip on taken
 * out, at most MAX_FILE_NAME characters. Refused when nothing is left.
 */
function canonicalFileName(name) {
  if (typeof name !== 'string') throw new StoreError('bad-name', "an attachment's file name must be text.");
  // eslint-disable-next-line no-control-regex
  const clean = name.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f"]/g, '').trim().slice(0, MAX_FILE_NAME);
  if (!clean || clean === '.' || clean === '..') throw new StoreError('bad-name', 'an attachment needs a file name.');
  return clean;
}

/**
 * A tag's name as sent, trimmed; refused (`bad-name`) when blank, too long,
 * or only "." or "..", which an address folds away (a page could not then
 * change or delete it by its own address).
 */
function tagName(name) {
  const clean = typeof name === 'string' ? name.trim() : '';
  if (!clean) throw new StoreError('bad-name', 'a tag needs a name; nothing was saved.');
  if (clean.length > MAX_TAG_NAME) throw new StoreError('bad-name', `a tag's name is at most ${MAX_TAG_NAME} characters; nothing was saved.`);
  if (clean === '.' || clean === '..') throw new StoreError('bad-name', `a tag cannot be named ${clean}; nothing was saved.`);
  return clean;
}

/** A tag's description as sent, trimmed (may be blank); refused (`bad-description`) when not text or too long. */
function tagDescription(description) {
  if (description != null && typeof description !== 'string') throw new StoreError('bad-description', "a tag's description is text; nothing was saved.");
  const clean = (description ?? '').trim();
  if (clean.length > MAX_TAG_DESCRIPTION) throw new StoreError('bad-description', `a tag's description is at most ${MAX_TAG_DESCRIPTION} characters; nothing was saved.`);
  return clean;
}

/** A topic's name as sent, trimmed; refused (`bad-name`) when blank or too long. */
function topicName(name) {
  const clean = typeof name === 'string' ? name.trim() : '';
  if (!clean) throw new StoreError('bad-name', 'a topic needs a name; nothing was saved.');
  if (clean.length > MAX_TOPIC_NAME) throw new StoreError('bad-name', `a topic's name is at most ${MAX_TOPIC_NAME} characters; nothing was saved.`);
  return clean;
}

/** A topic's description as sent, trimmed (may be blank); refused (`bad-description`) when not text or too long. */
function topicDescription(description) {
  if (description != null && typeof description !== 'string') throw new StoreError('bad-description', "a topic's description is text; nothing was saved.");
  const clean = (description ?? '').trim();
  if (clean.length > MAX_TOPIC_DESCRIPTION) throw new StoreError('bad-description', `a topic's description is at most ${MAX_TOPIC_DESCRIPTION} characters; nothing was saved.`);
  return clean;
}

/** The token counts an API usage row carries, in the order the page shows them. */
export const USAGE_COUNTS = Object.freeze(['input', 'output', 'cacheWrite', 'cacheRead']);
/** The longest an API usage row's action, model, ticket and session may be, in characters. */
const MAX_USAGE_TEXT = 200;

/**
 * An API usage row's fields as sent, cleaned, for addUsage and changeUsage.
 * `partial` lets a field be left out (undefined) to keep it. Refused
 * (`bad-usage`) with nothing written: a blank or too long action or model, a
 * time that does not read as one, a ticket that is not text, a count that is
 * not a whole number 0 or more.
 */
function usageFields(fields, { partial = false } = {}) {
  const out = {};
  const text = (key, label, { required }) => {
    const v = fields[key];
    if (v === undefined && partial) return;
    if (v == null || v === '') {
      if (required) throw new StoreError('bad-usage', `an API usage row needs ${label}; nothing was saved.`);
      out[key] = null;
      return;
    }
    if (typeof v !== 'string' || !v.trim()) throw new StoreError('bad-usage', `an API usage row's ${label} is text; nothing was saved.`);
    if (v.trim().length > MAX_USAGE_TEXT) throw new StoreError('bad-usage', `an API usage row's ${label} is at most ${MAX_USAGE_TEXT} characters; nothing was saved.`);
    out[key] = v.trim();
  };
  text('action', 'an action', { required: true });
  text('model', 'a model', { required: true });
  text('ticket', 'ticket', { required: false });
  text('account', 'account', { required: false });
  if (out.account != null && !/^[A-Za-z0-9][A-Za-z0-9_]*$/.test(out.account)) throw new StoreError('bad-usage', "an API usage row's account is letters, digits and _, starting with a letter or digit; nothing was saved.");
  if (fields.at !== undefined || !partial) {
    const when = Date.parse(fields.at);
    if (typeof fields.at !== 'string' || Number.isNaN(when)) throw new StoreError('bad-usage', 'an API usage row needs a time it happened; nothing was saved.');
    out.at = new Date(when).toISOString();
  }
  for (const key of USAGE_COUNTS) {
    const v = fields[key];
    if (v === undefined && partial) continue;
    const n = v === undefined || v === null || v === '' ? 0 : v;
    if (!Number.isSafeInteger(n) || n < 0) throw new StoreError('bad-usage', `an API usage row's ${key} is a whole number of tokens, 0 or more; nothing was saved.`);
    out[key] = n;
  }
  return out;
}

/** An API usage row as listed: `total` is its four counts added up. */
function usageFromRow(row) {
  const counts = { input: num(row.input), output: num(row.output), cacheWrite: num(row.cache_write), cacheRead: num(row.cache_read) };
  return {
    id: num(row.id),
    project: row.project,
    at: row.at,
    action: row.action,
    model: row.model,
    ticket: row.ticket ?? null,
    ...counts,
    total: counts.input + counts.output + counts.cacheWrite + counts.cacheRead,
    session: row.session ?? null,
    account: row.account ?? null,
    createdBy: num(row.created_by),
    createdByName: row.created_by_name ?? null,
    createdAt: row.created_at,
  };
}

/** A topic as listed: `tickets` is how many tickets carry it. */
function topicFromRow(row) {
  return {
    id: num(row.id),
    project: row.project,
    name: row.name,
    description: row.description,
    createdBy: num(row.created_by),
    createdByName: row.created_by_name ?? null,
    createdAt: row.created_at,
    tickets: num(row.tickets ?? 0),
  };
}

/** A saved tag as listed, before its task count is added. */
function tagFromRow(row) {
  return {
    name: row.name,
    description: row.description,
    createdBy: num(row.created_by),
    createdByName: row.created_by_name ?? null,
    createdAt: row.created_at,
  };
}

/** A project's context document as listed: everything but its bytes. */
function projectDocFromRow(row) {
  return {
    id: num(row.id),
    project: row.project,
    name: row.name,
    type: row.type,
    size: num(row.size),
    addedBy: num(row.added_by),
    createdAt: row.created_at,
  };
}

/**
 * A file fit to keep, as a ticket's attachment or a project's document:
 * its name and type made canonical, its bytes 1 to MAX_ATTACHMENT long.
 * `verb` is the word the refusals use ("attach", "upload").
 */
function checkedFile({ name, type, bytes }, verb) {
  const fileName = canonicalFileName(name);
  const fileType = canonicalFileType(type);
  if (!(bytes instanceof Uint8Array)) throw new StoreError('bad-file', "an attachment's file must be bytes.");
  if (bytes.length === 0) throw new StoreError('empty-file', `${fileName} is empty; there is nothing to ${verb}.`);
  if (bytes.length > MAX_ATTACHMENT) {
    throw new StoreError('too-large', `${fileName} is over ${MAX_ATTACHMENT / (1024 * 1024)} MB; ${verb} a smaller file.`);
  }
  return { fileName, fileType };
}

/** A content type fit to keep (`type/subtype`, lower-cased), or the generic one for anything else. */
function canonicalFileType(type) {
  const t = typeof type === 'string' ? type.split(';')[0].trim().toLowerCase() : '';
  return /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(t) ? t : 'application/octet-stream';
}

function eventFromRow(row) {
  return {
    id: num(row.id),
    ticket: row.ticket,
    actor: num(row.actor),
    field: row.field,
    from: row.from_value,
    to: row.to_value,
    at: row.at,
  };
}

/** How a field's value is written into an event row: text, or null. */
function eventValue(column, value) {
  if (value == null) return null;
  return column === 'tags' ? value : String(value);
}

/**
 * Open (or create) the store at `path`. `now` is the clock, replaceable in
 * tests; it returns an ISO time string.
 */
export function openStore(path, { now = () => new Date().toISOString() } = {}) {
  requireText(path, 'the database path');
  const db = new DatabaseSync(path);
  // Wait for another writer's lock rather than failing at once: a second
  // claimant blocks until the first commits, then sees the moved ticket.
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA foreign_keys = ON');
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  // A database made before actors had tokens, emails and passwords gains the
  // columns, empty; the unique indexes in SCHEMA need them, so this runs first.
  const hasActors = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'actors'").get();
  if (hasActors) {
    const actorColumns = new Set(db.prepare('PRAGMA table_info(actors)').all().map((c) => c.name));
    for (const [column, type] of Object.entries(LATER_ACTOR_COLUMNS)) {
      if (!actorColumns.has(column)) db.exec(`ALTER TABLE actors ADD COLUMN ${column} ${type}`);
    }
  }
  // Whether project membership is new to this database: if so, everyone
  // already in it joins every project below, so nothing changes for anyone.
  const hadMembers = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_members'").get());
  db.exec(SCHEMA);
  // A database made before projects had a web address, a logo, an owner, a
  // repository and an overview gains the columns, empty; every existing row is otherwise untouched.
  const projectColumns = new Set(db.prepare('PRAGMA table_info(projects)').all().map((c) => c.name));
  for (const [column, type] of Object.entries(LATER_PROJECT_COLUMNS)) {
    if (!projectColumns.has(column)) db.exec(`ALTER TABLE projects ADD COLUMN ${column} ${type}`);
  }
  // A database from before usage rows named the Claude account gains the column, empty.
  const usageColumns = new Set(db.prepare('PRAGMA table_info(api_usage)').all().map((c) => c.name));
  if (!usageColumns.has('account')) db.exec('ALTER TABLE api_usage ADD COLUMN account TEXT');
  // A database from before kept one next-tasks run per project, in
  // `next_suggestions`. Each such row becomes that project's first kept run
  // and the old table goes, all in one transaction, so this happens once.
  // The oldest of those tables lack the later columns, which read as empty.
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'next_suggestions'").get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const old = db.prepare('SELECT * FROM next_suggestions ORDER BY at, project').all();
      const add = db.prepare('INSERT INTO next_suggestion_runs (project, state, suggestions, message, at, type, guidance, shape, left_out) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const r of old) add.run(r.project, r.state, r.suggestions ?? null, r.message ?? null, r.at, r.type ?? null, r.guidance ?? null, r.shape ?? null, r.left_out ?? null);
      db.exec('DROP TABLE next_suggestions');
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  // A ticket's Kind was renamed Type. A database made before then
  // has a `kind` column: it is renamed in place, every value kept, and the
  // history rows that recorded a change to it are relabelled, so the ticket
  // page and every report read one name. It runs before the loop below, which
  // would otherwise add an empty `type` beside the old column.
  const ticketColumnsBefore = new Set(db.prepare('PRAGMA table_info(tickets)').all().map((c) => c.name));
  if (ticketColumnsBefore.has('kind') && !ticketColumnsBefore.has('type')) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('ALTER TABLE tickets RENAME COLUMN kind TO type');
      db.exec("UPDATE events SET field = 'type' WHERE field = 'kind'");
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  // A database made before tickets had a place gains the column, empty for
  // every ticket; no other column is touched.
  const ticketColumns = new Set(db.prepare('PRAGMA table_info(tickets)').all().map((c) => c.name));
  for (const [column, type] of Object.entries(LATER_TICKET_COLUMNS)) {
    if (!ticketColumns.has(column)) db.exec(`ALTER TABLE tickets ADD COLUMN ${column} ${type}`);
  }
  // The roles and permissions are the lists above, written in on every open,
  // so a new permission or role reaches an old database as a new row.
  ROLES.forEach((r, i) => db.prepare('INSERT INTO roles (name, description, position) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET description = excluded.description, position = excluded.position').run(r.name, r.description, i + 1));
  PERMISSIONS.forEach((p, i) => db.prepare('INSERT INTO permissions (name, description, position) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET description = excluded.description, position = excluded.position').run(p.name, p.description, i + 1));
  for (const [role, perms] of Object.entries(ROLE_PERMISSIONS)) {
    for (const perm of perms) db.prepare('INSERT OR IGNORE INTO role_permissions (role, permission) VALUES (?, ?)').run(role, perm);
  }

  /**
   * Run `fn` inside one transaction. IMMEDIATE takes the write lock before
   * the first read, so a compare-then-write can never interleave with
   * another connection's. Anything thrown rolls the whole thing back.
   * SQLite may already have rolled back by itself (disk full, I/O error);
   * then ROLLBACK fails with "no transaction is active", and the caller
   * must still see the real error, not that one.
   */
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // already rolled back; the original error is the one that matters
      }
      throw err;
    }
  }

  function actorExists(id) {
    return Boolean(db.prepare('SELECT 1 FROM actors WHERE id = ?').get(id));
  }

  function requireActor(id, what) {
    if (!Number.isInteger(id) || !actorExists(id)) {
      throw new StoreError('unknown-actor', `${what} ${id} is not a known actor.`);
    }
    return id;
  }

  /**
   * The checks every release write makes, inside its transaction: the
   * project exists and is not the home project, and the actor is its
   * operator as a person, or a loop. Answers the project.
   */
  function releaseWriteCheck(store, { project, actor, ownProject }) {
    if (typeof ownProject !== 'string' || !ownProject) {
      throw new StoreError('no-own-project', 'the caller did not say which project is the tracker\'s home, so no release can be named.');
    }
    const p = store.getProject(project);
    if (!p) throw new StoreError('unknown-project', `no project "${project}".`);
    if (p.slug === ownProject) {
      throw new StoreError('own-project', `${p.name} is the tracker's home project: its lanes always run main, so no release is named for it.`);
    }
    requireActor(actor, 'the actor');
    const who = store.getActor(actor);
    if (who.kind !== 'machine' && p.operator !== who.id) {
      throw new StoreError('not-allowed', `only ${p.name}'s operator, signed in as a person, or a loop may name the release it runs.`);
    }
    return p;
  }

  /**
   * Inside a release write's transaction: name `to` for project `p`, read
   * it back, and answer `{ project, from, to, changed }` (nothing written
   * when it already runs `to`).
   */
  function writeRelease(store, p, to, actor) {
    const before = store.projectReleases(p.slug)[0]?.release ?? null;
    if (before === to) return { project: p.slug, from: before, to, changed: false };
    db.prepare('INSERT INTO project_releases (project, release, actor, at) VALUES (?, ?, ?, ?)').run(p.slug, to, actor, now());
    const after = store.projectReleases(p.slug)[0];
    if (after?.release !== to || after.actor !== actor) {
      throw new StoreError('write-failed', `${p.name}'s release read back as ${after?.release ?? 'none'}, not ${to}.`);
    }
    return { project: p.slug, from: before, to, changed: true };
  }

  /** A person's id, or a thrown refusal: unknown, or a machine. */
  function requirePerson(id, what) {
    requireActor(id, what);
    const row = db.prepare('SELECT kind FROM actors WHERE id = ?').get(id);
    if (row.kind !== 'human') {
      throw new StoreError('machine-account', `${what} ${id} is a machine; a machine never holds an email, a password or a session.`);
    }
    return id;
  }

  /** `now()` plus `ms`, as ISO text. */
  function later(ms) {
    return new Date(new Date(now()).getTime() + ms).toISOString();
  }

  /** Whether an ISO time has passed by the store's clock. */
  function passed(at) {
    return new Date(at).getTime() <= new Date(now()).getTime();
  }

  /** A person's role: their row's, or contributor with none. Null for a machine or an unknown id. */
  function roleOf(actorId) {
    const row = db.prepare("SELECT a.kind, r.role FROM actors a LEFT JOIN user_roles r ON r.actor = a.id WHERE a.id = ?").get(actorId);
    if (!row || row.kind !== 'human') return null;
    return row.role ?? DEFAULT_ROLE;
  }

  /**
   * Whether an actor may change tickets in a project: a loop (a machine)
   * always; a person when they see the project (a member, or an admin) and
   * their role carries ticket.edit.
   */
  function canChangeTickets(actorId, slug) {
    const row = db.prepare('SELECT kind FROM actors WHERE id = ?').get(actorId);
    if (!row) return false;
    if (row.kind !== 'human') return true;
    const role = roleOf(actorId);
    if (!ROLE_PERMISSIONS[role]?.includes('ticket.edit')) return false;
    return role === 'admin' || isMember(slug, actorId);
  }

  /**
   * Whether an actor may file tickets in a project: a loop (a machine)
   * always; a person when they see the project (a member, or an admin) and
   * their role carries ticket.create (so a reviewer or viewer may not).
   */
  function canCreateTickets(actorId, slug) {
    const row = db.prepare('SELECT kind FROM actors WHERE id = ?').get(actorId);
    if (!row) return false;
    if (row.kind !== 'human') return true;
    const role = roleOf(actorId);
    if (!ROLE_PERMISSIONS[role]?.includes('ticket.create')) return false;
    return role === 'admin' || isMember(slug, actorId);
  }

  /**
   * Whether an actor may delete tickets: a loop (a machine) always; a person
   * when their role carries ticket.delete (a person with no role row is a
   * contributor, so is refused). Role only, not project membership.
   */
  function canDeleteTickets(actorId) {
    const row = db.prepare('SELECT kind FROM actors WHERE id = ?').get(actorId);
    if (!row) return false;
    if (row.kind !== 'human') return true;
    return Boolean(ROLE_PERMISSIONS[roleOf(actorId)]?.includes('ticket.delete'));
  }

  function adminCount() {
    return num(db.prepare("SELECT COUNT(*) AS n FROM user_roles r JOIN actors a ON a.id = r.actor WHERE r.role = 'admin' AND a.kind = 'human'").get().n);
  }

  /**
   * So nobody is locked out: while no person is an admin (a database from
   * before roles, or a new one whose first project has just been made), every
   * person who is a project's operator is made one. Who that is comes from
   * the projects' own rows, never a literal id. Once anyone is an admin this
   * does nothing, and setRole never lets the last one go.
   */
  function ensureAdmin() {
    if (adminCount() > 0) return;
    const operators = db.prepare("SELECT DISTINCT p.operator AS id FROM projects p JOIN actors a ON a.id = p.operator WHERE a.kind = 'human' ORDER BY p.operator").all();
    for (const { id } of operators) {
      db.prepare("INSERT INTO user_roles (actor, role, set_by, set_at) VALUES (?, 'admin', NULL, ?) ON CONFLICT (actor) DO UPDATE SET role = 'admin', set_by = NULL, set_at = excluded.set_at").run(id, now());
      if (roleOf(num(id)) !== 'admin') throw new StoreError('write-failed', `actor ${id} was not made admin.`);
    }
  }

  /** Set a person's email; inside or outside a transaction. Refuses one another person holds. */
  function writeEmail(actorId, email) {
    const holder = db.prepare('SELECT id FROM actors WHERE email = ?').get(email);
    if (holder && num(holder.id) !== actorId) {
      throw new StoreError('duplicate-email', `${email} already belongs to another person.`);
    }
    const r = db.prepare('UPDATE actors SET email = ? WHERE id = ?').run(email, actorId);
    if (num(r.changes) !== 1 || db.prepare('SELECT email FROM actors WHERE id = ?').get(actorId).email !== email) {
      throw new StoreError('write-failed', `actor ${actorId}'s email did not read back.`);
    }
  }

  /** Set a person's password (already checked for length); read back by matching it. */
  function writePassword(actorId, password) {
    const r = db.prepare('UPDATE actors SET password_hash = ? WHERE id = ?').run(hashPassword(password), actorId);
    const stored = db.prepare('SELECT password_hash FROM actors WHERE id = ?').get(actorId)?.password_hash;
    if (num(r.changes) !== 1 || !passwordMatches(password, stored)) {
      throw new StoreError('write-failed', `actor ${actorId}'s password did not read back.`);
    }
  }

  function endSessionsOf(actorId) {
    return num(db.prepare('DELETE FROM sessions WHERE actor = ?').run(actorId).changes);
  }

  /** The ids of the topics a ticket carries, smallest first. */
  function topicIdsOf(ticket) {
    return db.prepare('SELECT topic FROM ticket_topics WHERE ticket = ? ORDER BY topic').all(ticket).map((r) => num(r.topic));
  }

  /** A topic's row with its maker's name and how many tickets carry it, or undefined. */
  function topicRowWithCount(id) {
    return db.prepare(`SELECT t.*, ac.name AS created_by_name,
        (SELECT COUNT(*) FROM ticket_topics tt WHERE tt.topic = t.id) AS tickets
      FROM topics t LEFT JOIN actors ac ON ac.id = t.created_by WHERE t.id = ?`).get(id);
  }

  /**
   * The project and its tag spelled exactly `name`, as listTags answers
   * them; `unknown-project`, or `unknown-tag` when the project has no such
   * tag, saved or in use.
   */
  function projectTag(store, project, name) {
    const p = store.getProject(project);
    if (!p) throw new StoreError('unknown-project', `no project "${project}".`);
    const tag = typeof name === 'string' ? store.listTags(p.slug).find((t) => t.name === name) : undefined;
    if (!tag) throw new StoreError('unknown-tag', `project "${p.slug}" has no tag ${name}; nothing was changed.`);
    return { p, tag };
  }

  /**
   * Every ticket of `project` carrying the tag `from` gets `to` in its place
   * (null: taken off), once, where `from` stood; each changed ticket gets one
   * `tags` event and a version step, read back. Answers the changed ids.
   * Run inside a transaction.
   */
  function retagTickets(project, from, to, actor, at) {
    const changed = [];
    for (const row of db.prepare('SELECT id, tags, version FROM tickets WHERE project = ? ORDER BY number').all(project)) {
      let before;
      try { before = JSON.parse(row.tags); } catch { continue; }
      if (!Array.isArray(before) || !before.includes(from)) continue;
      const after = [];
      for (const t of before) {
        const next = t === from ? to : t;
        if (next != null && !after.includes(next)) after.push(next);
      }
      const value = JSON.stringify(after);
      const r = db.prepare('UPDATE tickets SET tags = ?, updated_at = ?, version = version + 1 WHERE id = ? AND version = ?')
        .run(value, at, row.id, num(row.version));
      if (num(r.changes) !== 1 || ticketRow(row.id).tags !== value) {
        throw new StoreError('write-failed', `ticket ${row.id}'s tags did not read back without ${from}.`);
      }
      writeEvent(row.id, actor, 'tags', row.tags, value, at);
      changed.push(row.id);
    }
    return changed;
  }

  /** Topic `id`'s row, only when it is a topic of `project`; else `unknown-topic`. */
  function projectTopicRow(project, id) {
    const n = Number(id);
    const row = Number.isInteger(n) && n > 0 ? db.prepare('SELECT * FROM topics WHERE id = ?').get(n) : undefined;
    if (!row || row.project !== String(project)) throw new StoreError('unknown-topic', `project "${project}" has no topic ${id}; nothing was changed.`);
    return row;
  }

  /** An API usage row as listed, by id, or null. */
  function usageRow(id) {
    const row = db.prepare('SELECT u.*, ac.name AS created_by_name FROM api_usage u LEFT JOIN actors ac ON ac.id = u.created_by WHERE u.id = ?').get(id);
    return row ? usageFromRow(row) : null;
  }

  /** `project`'s API usage row `id`, as listed; `unknown-usage` when the project has no such row. */
  function projectUsageRow(project, id) {
    const n = Number(id);
    const row = Number.isInteger(n) && n > 0 ? usageRow(n) : null;
    if (!row || row.project !== String(project)) throw new StoreError('unknown-usage', `project "${project}" has no API usage row ${id}; nothing was changed.`);
    return row;
  }

  /** Whether a read-back API usage row holds every field `wanted` names. */
  function usageMatches(back, wanted) {
    return ['project', 'at', 'action', 'model', 'ticket', 'account', ...USAGE_COUNTS].every((key) => wanted[key] === undefined || back[key] === wanted[key]);
  }

  function ticketRow(id) {
    return db.prepare('SELECT * FROM tickets WHERE id = ?').get(String(id));
  }

  function requireTicketRow(id) {
    const row = ticketRow(id);
    if (!row) throw new StoreError('unknown-ticket', `no ticket ${id}.`);
    return row;
  }

  /** Attachment `id` on ticket `ticket` (its row, without the bytes), or a StoreError 'unknown-attachment'. */
  function attachmentRow(ticket, id) {
    const n = Number(id);
    const row = Number.isInteger(n) && n > 0
      ? db.prepare('SELECT id, ticket, name, type, size, added_by, created_at FROM attachments WHERE ticket = ? AND id = ?').get(String(ticket), n)
      : null;
    if (!row) throw new StoreError('unknown-attachment', `ticket ${ticket} has no attachment ${id}.`);
    return row;
  }

  function writeEvent(ticket, actor, field, from, to, at) {
    db.prepare(
      'INSERT INTO events (ticket, actor, field, from_value, to_value, at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(ticket, actor, field, from, to, at);
  }

  /**
   * The suggestions a new ticket says it was filed from, checked against the
   * kept run: `{ run, places }`, places counted from 1. Answers the run's row,
   * or refuses (`bad-suggestion`). Inside a transaction.
   */
  function suggestionRun(suggestion) {
    const refuse = (why) => new StoreError('bad-suggestion', `${why} Nothing was filed.`);
    const { run, places } = suggestion ?? {};
    if (!Number.isInteger(run) || !Array.isArray(places) || places.length === 0 || !places.every((p) => Number.isInteger(p) && p > 0) || new Set(places).size !== places.length) {
      throw refuse('a ticket filed from a suggestion names a run id and its places in that run, each a whole number from 1.');
    }
    const row = db.prepare('SELECT * FROM next_suggestion_runs WHERE id = ?').get(run);
    if (!row) throw refuse(`no Suggest Next Tasks run ${run} is kept: run it again.`);
    const length = row.state === 'done' && row.shape !== 'map' ? JSON.parse(row.suggestions).length : 0;
    const past = places.find((p) => p > length);
    if (past !== undefined) throw refuse(`Suggest Next Tasks run ${run} has ${length} suggestion(s), so there is no number ${past}.`);
    return row;
  }

  /** Mark a just-filed ticket with its run, and the run with the ticket. Inside a transaction. */
  function markSuggested(id, suggestion) {
    const row = suggestionRun(suggestion);
    const places = [...suggestion.places].sort((a, b) => a - b);
    db.prepare('UPDATE tickets SET suggest_run = ?, suggest_at = ?, suggest_places = ? WHERE id = ?').run(num(row.id), row.at, JSON.stringify(places), id);
    const filed = { ...JSON.parse(row.filed ?? '{}'), ...Object.fromEntries(places.map((p) => [p, id])) };
    db.prepare('UPDATE next_suggestion_runs SET filed = ? WHERE id = ?').run(JSON.stringify(filed), row.id);
    const ticket = ticketFromRow(ticketRow(id));
    const kept = JSON.parse(db.prepare('SELECT filed FROM next_suggestion_runs WHERE id = ?').get(row.id).filed);
    if (ticket.suggestion?.run !== num(row.id) || !places.every((p) => kept[p] === id)) {
      throw new StoreError('write-failed', `ticket ${id}'s suggestion mark did not read back; nothing was filed.`);
    }
    return ticket;
  }

  /** A new ticket's fields, checked before any transaction opens. */
  function checkNewTicket({ project, actor, name, description = '', status, priority = null, tags = [], assignee = null, loopNote = '', type = null, startedBy = null, outcome = null }) {
    requireText(name, "a ticket's name");
    const t = {
      project, actor, name, description: String(description), status: canonicalStatus(status),
      priority: canonicalPriority(priority), tags: canonicalTags(tags), assignee, loopNote: String(loopNote),
      type: canonicalClass('type', type), startedBy: canonicalClass('startedBy', startedBy), outcome: canonicalClass('outcome', outcome),
    };
    requireClosedForOutcome(t.outcome, t.status);
    return t;
  }

  /** Insert a checked ticket at `at`; call inside a transaction. */
  function insertTicket(t, at, updatedAt) {
    requireActor(t.actor, 'the filer');
    if (t.assignee != null) requireActor(t.assignee, 'the assignee');
    const proj = db.prepare('SELECT prefix, next_number FROM projects WHERE slug = ?').get(t.project);
    if (!proj) throw new StoreError('unknown-project', `no project "${t.project}".`);
    const number = num(proj.next_number);
    const id = `${proj.prefix}-${number}`;
    db.prepare('UPDATE projects SET next_number = ? WHERE slug = ?').run(number + 1, t.project);
    db.prepare(
      `INSERT INTO tickets (id, project, number, name, description, status, priority, tags, assignee, loop_note, type, started_by, outcome, created_at, updated_at, version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    ).run(id, t.project, number, t.name, t.description, t.status, t.priority, t.tags, t.assignee, t.loopNote, t.type ?? null, t.startedBy ?? null, t.outcome ?? null, at, updatedAt ?? at);
    writeEvent(id, t.actor, 'created', null, t.status, at);
    return ticketFromRow(ticketRow(id));
  }

  /** Insert a comment at `at`; call inside a transaction. */
  function insertComment({ ticket, author, body, parent }, at) {
    requireActor(author, 'the author');
    const row = requireTicketRow(ticket);
    if (parent != null) {
      const p = db.prepare('SELECT ticket FROM comments WHERE id = ?').get(parent);
      if (!p || p.ticket !== row.id) {
        throw new StoreError('bad-parent', `comment ${parent} is not on ticket ${row.id}.`);
      }
    }
    const r = db.prepare('INSERT INTO comments (ticket, parent, author, body, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(row.id, parent, author, body, at);
    return commentFromRow(db.prepare('SELECT * FROM comments WHERE id = ?').get(r.lastInsertRowid));
  }

  function importedRow(source, kind, sourceId) {
    const row = db.prepare('SELECT new_id FROM imported_ids WHERE source = ? AND kind = ? AND source_id = ?')
      .get(source, kind, sourceId);
    return row ? row.new_id : null;
  }

  function refuseIfImported(source, kind, sourceId) {
    if (importedRow(source, kind, sourceId) != null) {
      throw new StoreError('already-imported', `${source} ${kind} ${sourceId} is already imported.`);
    }
  }

  /** Record a map row; refuses if this old id already maps somewhere. Inside a transaction. */
  function recordImport(source, kind, sourceId, newId) {
    refuseIfImported(source, kind, sourceId);
    db.prepare('INSERT INTO imported_ids (source, kind, source_id, new_id) VALUES (?, ?, ?, ?)')
      .run(source, kind, sourceId, String(newId));
  }

  /** Whether a person is a member of a project. */
  function isMember(slug, actorId) {
    return Boolean(db.prepare('SELECT 1 FROM project_members WHERE project = ? AND actor = ?').get(slug, actorId));
  }

  /**
   * Make a person a member of a project if they are not one yet; a machine,
   * an unknown id or null does nothing (a machine is never a member). Read
   * back. Answers whether a row was written.
   */
  function joinIfPerson(slug, actorId, by) {
    if (actorId == null) return false;
    const row = db.prepare('SELECT kind FROM actors WHERE id = ?').get(actorId);
    if (!row || row.kind !== 'human' || isMember(slug, actorId)) return false;
    db.prepare('INSERT INTO project_members (project, actor, added_by, added_at) VALUES (?, ?, ?, ?)').run(slug, actorId, by ?? null, now());
    if (!isMember(slug, actorId)) throw new StoreError('write-failed', `actor ${actorId} was not made a member of "${slug}".`);
    return true;
  }

  /** Every project's owner and operator, when a person, is one of its members. */
  function ensureRequiredMembers() {
    for (const p of db.prepare('SELECT slug, owner, operator FROM projects').all()) {
      joinIfPerson(p.slug, p.owner == null ? null : num(p.owner), null);
      joinIfPerson(p.slug, p.operator == null ? null : num(p.operator), null);
    }
  }

  /** The person, project and admin checks addMember and removeMember share; answers the project. */
  function checkMemberChange(project, actor, by, verb) {
    requireActor(by, `the person ${verb} the member`);
    if (roleOf(by) !== 'admin') {
      throw new StoreError('not-admin', `only an admin may ${verb === 'adding' ? 'add' : 'remove'} a project's members.`);
    }
    const p = db.prepare('SELECT slug, name, owner, operator FROM projects WHERE slug = ?').get(project);
    if (!p) throw new StoreError('unknown-project', `no project "${project}".`);
    requireActor(actor, 'the member');
    if (db.prepare('SELECT kind FROM actors WHERE id = ?').get(actor).kind !== 'human') {
      throw new StoreError('machine-account', `actor ${actor} is a machine; a machine is never a project's member.`);
    }
    return p;
  }

  if (!hadMembers) {
    // Membership is new here: every person joins every project, so nobody loses anything.
    transaction(() => {
      const people = db.prepare("SELECT id FROM actors WHERE kind = 'human' ORDER BY id").all();
      for (const { slug } of db.prepare('SELECT slug FROM projects ORDER BY slug').all()) {
        for (const { id } of people) joinIfPerson(slug, num(id), null);
      }
    });
  }
  ensureRequiredMembers();
  ensureAdmin();

  return {
    /**
     * A person or a machine that acts on tickets. `siteUrl` marks a machine
     * as an outside site (docs/OUTSIDE_SITE_API.md): the page its invite and
     * reset links open. Only a machine may be a site.
     */
    createActor({ kind, name, siteUrl = null, actsFor = null, allowed = null }) {
      if (!ACTOR_KINDS.includes(kind)) {
        throw new StoreError('bad-actor', `an actor's kind is ${ACTOR_KINDS.join(' or ')}, not "${kind}".`);
      }
      requireText(name, "an actor's name");
      if (siteUrl != null && kind !== 'machine') {
        throw new StoreError('bad-actor', 'only a machine may be a site; a person never holds a site address.');
      }
      const site = siteUrl == null ? null : checkSiteUrl(siteUrl);
      let list = null;
      if (actsFor != null || allowed != null) {
        if (kind !== 'machine') throw new StoreError('bad-actor', 'only a machine may act for a person; a person never holds a delegate sign-in.');
        if (site != null) throw new StoreError('bad-actor', 'a site is not a delegate: an actor is one or the other.');
        if (!Number.isInteger(actsFor)) throw new StoreError('bad-actor', `a delegate acts for a person's actor id (a whole number), not "${actsFor}".`);
        const person = db.prepare('SELECT kind FROM actors WHERE id = ?').get(actsFor);
        if (!person) throw new StoreError('unknown-actor', `actor ${actsFor} is not a known actor, so nothing was made.`);
        if (person.kind !== 'human') throw new StoreError('bad-actor', `a delegate acts for a person; actor ${actsFor} is a machine.`);
        if (!Array.isArray(allowed) || allowed.length === 0) {
          throw new StoreError('bad-actor', `a delegate needs at least one allowed action: ${DELEGATE_ACTIONS.join(', ')}.`);
        }
        const unknown = allowed.filter((a) => !DELEGATE_ACTIONS.includes(a));
        if (unknown.length) {
          throw new StoreError('bad-actor', `unknown action ${unknown.map((a) => `"${a}"`).join(', ')}; a delegate may be allowed ${DELEGATE_ACTIONS.join(', ')}. Nothing was made.`);
        }
        list = DELEGATE_ACTIONS.filter((a) => allowed.includes(a)).join(',');
      }
      const r = db.prepare('INSERT INTO actors (kind, name, site_url, acts_for, allowed) VALUES (?, ?, ?, ?, ?)').run(kind, name, site, actsFor, list);
      const id = num(r.lastInsertRowid);
      const back = db.prepare('SELECT site_url, acts_for, allowed FROM actors WHERE id = ?').get(id);
      if (back?.site_url !== site) {
        throw new StoreError('write-failed', `actor ${id}'s site address did not save.`);
      }
      if ((back?.acts_for ?? null) !== actsFor || (back?.allowed ?? null) !== list) {
        throw new StoreError('write-failed', `actor ${id}'s delegate sign-in did not save.`);
      }
      return { id, kind, name };
    },

    /**
     * The delegate sign-in of actor `actorId`: `{ actsFor, allowed }` (the
     * person's actor id and the allowed actions), or null for any actor that
     * is not a delegate.
     */
    delegateOf(actorId) {
      if (!Number.isInteger(actorId)) return null;
      const row = db.prepare("SELECT acts_for, allowed FROM actors WHERE id = ? AND kind = 'machine' AND acts_for IS NOT NULL").get(actorId);
      if (!row) return null;
      return { actsFor: num(row.acts_for), allowed: String(row.allowed ?? '').split(',').filter(Boolean) };
    },

    /** Every delegate sign-in, oldest first: `{ id, name, actsFor }`, actsFor the person's actor id. Never a token. */
    listDelegates() {
      return db.prepare("SELECT id, name, acts_for FROM actors WHERE kind = 'machine' AND acts_for IS NOT NULL ORDER BY id").all()
        .map((row) => ({ id: num(row.id), name: row.name, actsFor: num(row.acts_for) }));
    },

    /** The page address of the site actor `actorId`, or null for any actor that is not a site. */
    siteUrlOf(actorId) {
      if (!Number.isInteger(actorId)) return null;
      return db.prepare("SELECT site_url FROM actors WHERE id = ? AND kind = 'machine'").get(actorId)?.site_url ?? null;
    },

    /** Every outside site, oldest first: `{ id, name, url }`, for the Users page's "Send the link to". Never a token. */
    listSites() {
      return db.prepare("SELECT id, name, site_url FROM actors WHERE kind = 'machine' AND site_url IS NOT NULL ORDER BY id").all()
        .map((row) => ({ id: num(row.id), name: row.name, url: row.site_url }));
    },

    getActor(id) {
      const row = db.prepare('SELECT * FROM actors WHERE id = ?').get(id);
      return row ? { id: num(row.id), kind: row.kind, name: row.name } : null;
    },

    /** Every actor of this kind with this name, oldest first. */
    actorsNamed({ kind, name }) {
      return db.prepare('SELECT id FROM actors WHERE kind = ? AND name = ? ORDER BY id').all(kind, name)
        .map((row) => this.getActor(num(row.id)));
    },

    /**
     * Give an actor a new sign-in token, replacing any old one. The token is
     * returned here and nowhere else: only its hash is stored.
     */
    issueToken(actorId) {
      requireActor(actorId, 'the actor');
      const token = randomBytes(32).toString('base64url');
      const r = db.prepare('UPDATE actors SET token_hash = ? WHERE id = ?').run(hashToken(token), actorId);
      if (num(r.changes) !== 1) throw new StoreError('write-failed', `actor ${actorId} was not given a token.`);
      if (this.actorForToken(token)?.id !== actorId) {
        throw new StoreError('write-failed', `actor ${actorId}'s token did not read back.`);
      }
      return token;
    },

    /**
     * Stop an actor signing in: its token, if any, no longer finds it. For a
     * token that was issued but must not be used (tracker/signins.mjs).
     */
    revokeToken(actorId) {
      requireActor(actorId, 'the actor');
      const r = db.prepare('UPDATE actors SET token_hash = NULL WHERE id = ?').run(actorId);
      if (num(r.changes) !== 1) throw new StoreError('write-failed', `actor ${actorId}'s token was not revoked.`);
    },

    /** The actor a token belongs to, or null for a missing or unknown token. */
    actorForToken(token) {
      if (typeof token !== 'string' || !token) return null;
      const row = db.prepare('SELECT id FROM actors WHERE token_hash = ?').get(hashToken(token));
      return row ? this.getActor(num(row.id)) : null;
    },

    /**
     * Set a person's email: trimmed, lower-cased, unique whatever its case.
     * A machine is refused (`machine-account`), an email another person
     * holds is refused (`duplicate-email`). Read back.
     */
    setEmail(actorId, email) {
      const e = canonicalEmail(email);
      requirePerson(actorId, 'the actor');
      transaction(() => writeEmail(actorId, e));
      return e;
    },

    /** A person's email, or null if they have none. */
    emailOf(actorId) {
      return db.prepare("SELECT email FROM actors WHERE id = ? AND kind = 'human'").get(actorId)?.email ?? null;
    },

    /** The person an email belongs to, in any case, or null. */
    actorForEmail(email) {
      if (typeof email !== 'string') return null;
      const row = db.prepare("SELECT id FROM actors WHERE email = ? AND kind = 'human'").get(email.trim().toLowerCase());
      return row ? this.getActor(num(row.id)) : null;
    },

    /**
     * Set a person's password: at least 12 characters (`weak-password`),
     * stored only as a salted scrypt hash. A machine is refused. Read back.
     */
    setPassword(actorId, password) {
      requirePassword(password);
      requirePerson(actorId, 'the actor');
      writePassword(actorId, password);
    },

    /**
     * The person this email and password belong to, or null for a wrong
     * password, an unknown email or a person with no password yet. Never says
     * which: an unknown email takes as long to refuse as a wrong password.
     */
    checkPassword({ email, password }) {
      const e = typeof email === 'string' ? email.trim().toLowerCase() : '';
      const row = db.prepare("SELECT id, password_hash FROM actors WHERE email = ? AND kind = 'human'").get(e);
      const matches = passwordMatches(typeof password === 'string' ? password : '', row?.password_hash ?? NOBODY);
      return row?.password_hash && matches ? this.getActor(num(row.id)) : null;
    },

    /**
     * `checkPassword` for signing in, answered as a promise: the password
     * check does not block, so pages, lanes and other calls are answered
     * while it runs. An unknown email is still checked against a hash nobody
     * matches, so it takes as long to refuse as a wrong password. A
     * password changed while it was checked does not sign in.
     */
    async checkPasswordAsync({ email, password }) {
      const e = typeof email === 'string' ? email.trim().toLowerCase() : '';
      const row = db.prepare("SELECT id, password_hash FROM actors WHERE email = ? AND kind = 'human'").get(e);
      const matches = await passwordMatchesAsync(typeof password === 'string' ? password : '', row?.password_hash ?? NOBODY);
      if (!row?.password_hash || !matches) return null;
      // The password may have been reset while it was checked: the old one
      // must not sign in once more.
      const now = db.prepare("SELECT password_hash FROM actors WHERE id = ? AND kind = 'human'").get(row.id);
      return now?.password_hash === row.password_hash ? this.getActor(num(row.id)) : null;
    },

    /**
     * Start a 30-day session for a person. Answers `{ token, expiresAt }`;
     * the token is returned here and nowhere else, only its hash is stored.
     * A machine is refused.
     */
    startSession(actorId) {
      requirePerson(actorId, 'the actor');
      const token = randomBytes(32).toString('base64url');
      const expiresAt = later(SESSION_LIFETIME);
      db.prepare('INSERT INTO sessions (token_hash, actor, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .run(hashToken(token), actorId, now(), expiresAt);
      if (this.actorForSession(token)?.id !== actorId) {
        throw new StoreError('write-failed', `actor ${actorId}'s session did not read back.`);
      }
      return { token, expiresAt };
    },

    /** The person a session token belongs to, or null for a missing, unknown, ended or expired one. */
    actorForSession(token) {
      if (typeof token !== 'string' || !token) return null;
      const row = db.prepare('SELECT actor, expires_at FROM sessions WHERE token_hash = ?').get(hashToken(token));
      if (!row || passed(row.expires_at)) return null;
      return this.getActor(num(row.actor));
    },

    /** End one session (signing out). Answers whether there was one to end. */
    endSession(token) {
      if (typeof token !== 'string' || !token) return false;
      return num(db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token)).changes) === 1;
    },

    /** End every session a person has. Answers how many ended. */
    endAllSessions(actorId) {
      requireActor(actorId, 'the actor');
      return endSessionsOf(actorId);
    },

    /**
     * Make a single-use emailed link. `setup` gives an existing person
     * (`actor`) an email and a password; `invite` makes a new person at
     * `email` (which nobody may hold yet); `reset` sets a new password for
     * the person `email` belongs to (`unknown-email` if nobody). `madeBy` is
     * who asked for it (for a reset, the person themselves when omitted).
     * Answers `{ token, expiresAt }`; only the token's hash is stored.
     */
    makeLink({ purpose, email, actor = null, madeBy = null }) {
      if (!LINK_PURPOSES.includes(purpose)) {
        throw new StoreError('bad-link', `a link's purpose is ${LINK_PURPOSES.join(', ')}, not "${purpose}".`);
      }
      const e = canonicalEmail(email);
      return transaction(() => {
        const holder = this.actorForEmail(e);
        let forActor = null;
        if (purpose === 'setup') {
          forActor = requirePerson(actor, 'the person being set up');
          if (holder && holder.id !== forActor) throw new StoreError('duplicate-email', `${e} already belongs to another person.`);
        } else if (purpose === 'invite') {
          if (actor != null) throw new StoreError('bad-link', 'an invite is for a new person; it names no actor.');
          if (holder) throw new StoreError('duplicate-email', `${e} already belongs to a person.`);
          const open = db.prepare("SELECT expires_at FROM account_links WHERE purpose = 'invite' AND email = ? AND used_at IS NULL").all(e);
          if (open.some((row) => !passed(row.expires_at))) throw new StoreError('duplicate-invite', `${e} already has an open invite.`);
        } else {
          if (!holder) throw new StoreError('unknown-email', `no person has the email ${e}.`);
          if (actor != null && actor !== holder.id) throw new StoreError('bad-link', `${e} is not actor ${actor}'s email.`);
          forActor = holder.id;
        }
        const by = requireActor(madeBy ?? (purpose === 'reset' ? forActor : null), 'the maker of the link');
        const token = randomBytes(32).toString('base64url');
        const expiresAt = later(LINK_LIFETIME[purpose]);
        db.prepare(
          'INSERT INTO account_links (token_hash, purpose, email, actor, made_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        ).run(hashToken(token), purpose, e, forActor, by, now(), expiresAt);
        if (!db.prepare('SELECT 1 FROM account_links WHERE token_hash = ? AND used_at IS NULL').get(hashToken(token))) {
          throw new StoreError('write-failed', `the ${purpose} link for ${e} did not read back.`);
        }
        return { token, expiresAt };
      });
    },

    /**
     * Use an emailed link with a new password (and, for an invite, the new
     * person's name). A setup link sets that person's email and password;
     * an invite makes the person; a reset sets the password and ends every
     * session that person had. Refused, with nothing written: `unknown-link`,
     * `used-link`, `expired-link`, and `weak-password` before the link is
     * spent. The check and the use are one transaction. Answers
     * `{ purpose, actor }`.
     */
    useLink({ token, password, name }) {
      requirePassword(password);
      return transaction(() => {
        const row = typeof token === 'string' && token
          ? db.prepare('SELECT * FROM account_links WHERE token_hash = ?').get(hashToken(token))
          : null;
        if (!row) throw new StoreError('unknown-link', 'this link is not one the tracker made.');
        if (row.used_at != null) throw new StoreError('used-link', 'this link has already been used.');
        if (passed(row.expires_at)) throw new StoreError('expired-link', 'this link has expired.');
        let actorId = num(row.actor);
        if (row.purpose === 'invite') {
          requireText(name, "the new person's name");
          actorId = this.createActor({ kind: 'human', name: name.trim() }).id;
        } else {
          requirePerson(actorId, 'the person the link is for');
        }
        if (row.purpose !== 'reset') writeEmail(actorId, row.email);
        writePassword(actorId, password);
        if (row.purpose === 'reset') endSessionsOf(actorId);
        const r = db.prepare('UPDATE account_links SET used_at = ?, actor = ? WHERE token_hash = ? AND used_at IS NULL')
          .run(now(), actorId, row.token_hash);
        if (num(r.changes) !== 1) throw new StoreError('write-failed', 'the link was not marked used.');
        return { purpose: row.purpose, actor: this.getActor(actorId) };
      });
    },

    /**
     * What an emailed link is for, without using it: `{ purpose, email,
     * expiresAt }`, for the set-password page to show. Refused as useLink
     * refuses: `unknown-link`, `used-link`, `expired-link`.
     */
    linkInfo(token) {
      const row = typeof token === 'string' && token
        ? db.prepare('SELECT purpose, email, expires_at, used_at FROM account_links WHERE token_hash = ?').get(hashToken(token))
        : null;
      if (!row) throw new StoreError('unknown-link', 'this link is not one the tracker made.');
      if (row.used_at != null) throw new StoreError('used-link', 'this link has already been used.');
      if (passed(row.expires_at)) throw new StoreError('expired-link', 'this link has expired.');
      return { purpose: row.purpose, email: row.email, expiresAt: row.expires_at };
    },

    /**
     * Withdraw an emailed link nobody has used, so it can never be used (an
     * email that did not go out). Answers whether there was one to withdraw;
     * read back.
     */
    cancelLink(token) {
      if (typeof token !== 'string' || !token) return false;
      const hash = hashToken(token);
      const gone = num(db.prepare('DELETE FROM account_links WHERE token_hash = ? AND used_at IS NULL').run(hash).changes) === 1;
      if (db.prepare('SELECT 1 FROM account_links WHERE token_hash = ? AND used_at IS NULL').get(hash)) {
        throw new StoreError('write-failed', 'the link was not withdrawn.');
      }
      return gone;
    },

    /**
     * The invites nobody has used yet and that have not expired, oldest
     * first: `{ id, email, invitedBy: { id, name }, createdAt, expiresAt }`.
     * The id is the row's own number, for cancelInvite; never the token or
     * its hash.
     */
    listInvites() {
      return db.prepare(
        "SELECT l.rowid AS id, l.email, l.made_by, a.name AS made_by_name, l.created_at, l.expires_at FROM account_links l JOIN actors a ON a.id = l.made_by WHERE l.purpose = 'invite' AND l.used_at IS NULL ORDER BY l.created_at, l.rowid",
      ).all()
        .filter((row) => !passed(row.expires_at))
        .map((row) => ({
          id: num(row.id), email: row.email, invitedBy: { id: num(row.made_by), name: row.made_by_name },
          createdAt: row.created_at, expiresAt: row.expires_at,
        }));
    },

    /**
     * Cancel an invite nobody has used, so its link is refused from then on.
     * `unknown-invite` for an id that is not an unused invite (a used one is
     * kept as the record). Read back.
     */
    cancelInvite(id) {
      if (!Number.isInteger(id)) throw new StoreError('unknown-invite', `there is no open invite ${id}.`);
      return transaction(() => {
        const r = db.prepare("DELETE FROM account_links WHERE rowid = ? AND purpose = 'invite' AND used_at IS NULL").run(id);
        if (num(r.changes) !== 1) throw new StoreError('unknown-invite', `there is no open invite ${id}.`);
        if (db.prepare('SELECT 1 FROM account_links WHERE rowid = ?').get(id)) {
          throw new StoreError('write-failed', `invite ${id} was not cancelled.`);
        }
        return { cancelled: id };
      });
    },

    /** Every actor, people and machines, oldest first: the search's Created by and Assigned to. Never a token. */
    listActors() {
      return db.prepare('SELECT id, kind, name FROM actors ORDER BY id').all()
        .map((row) => ({ id: num(row.id), kind: row.kind, name: row.name }));
    },

    /** Every person (never a machine), oldest first: the owner a project may name. Never a token. */
    listPeople() {
      return db.prepare("SELECT id, name FROM actors WHERE kind = 'human' ORDER BY id").all()
        .map((row) => ({ id: num(row.id), name: row.name }));
    },

    /**
     * What the Users page shows about each person, worked out from what is
     * stored, in one query each (never one per person): `{ lastActive, joined,
     * open }` by actor id. `lastActive` is the time of the newest comment or
     * ticket change they made (null for neither; reading pages leaves no
     * record), `joined` when they used their setup or invite link (null when
     * there is no such record), `open` their assigned tickets that are not
     * Live, as a count per project slug, for the caller to narrow.
     */
    peopleFacts() {
      const facts = new Map();
      const of = (id) => {
        const key = num(id);
        if (!facts.has(key)) facts.set(key, { lastActive: null, joined: null, open: {} });
        return facts.get(key);
      };
      const newer = (f, at) => { if (at != null && (f.lastActive == null || at > f.lastActive)) f.lastActive = at; };
      for (const r of db.prepare('SELECT author AS id, MAX(created_at) AS at FROM comments GROUP BY author').all()) newer(of(r.id), r.at);
      for (const r of db.prepare('SELECT actor AS id, MAX(at) AS at FROM events GROUP BY actor').all()) newer(of(r.id), r.at);
      for (const r of db.prepare("SELECT actor AS id, MIN(used_at) AS at FROM account_links WHERE purpose IN ('setup', 'invite') AND used_at IS NOT NULL AND actor IS NOT NULL GROUP BY actor").all()) of(r.id).joined = r.at;
      const marks = TERMINAL_STATUSES.map(() => '?').join(', ');
      for (const r of db.prepare(`SELECT assignee AS id, project, COUNT(*) AS n FROM tickets WHERE assignee IS NOT NULL AND status NOT IN (${marks}) GROUP BY assignee, project`).all(...TERMINAL_STATUSES)) of(r.id).open[r.project] = num(r.n);
      return facts;
    },

    /**
     * The five roles, in order: `{ name, description, permissions }`, the
     * permissions as their names in the permissions' own order.
     */
    listRoles() {
      const order = db.prepare('SELECT name FROM permissions ORDER BY position').all().map((r) => r.name);
      return db.prepare('SELECT name, description FROM roles ORDER BY position').all().map((r) => {
        const has = new Set(db.prepare('SELECT permission FROM role_permissions WHERE role = ?').all(r.name).map((x) => x.permission));
        return { name: r.name, description: r.description, permissions: order.filter((p) => has.has(p)) };
      });
    },

    /** Every permission, in order: `{ name, description }`. */
    listPermissions() {
      return db.prepare('SELECT name, description FROM permissions ORDER BY position').all()
        .map((r) => ({ name: r.name, description: r.description }));
    },

    /** A person's role (contributor if none was ever set); null for a machine or an unknown id. Machines have no role. */
    roleOf(actorId) {
      return roleOf(actorId);
    },

    /** Whether an actor may delete tickets: a machine always, a person whose role carries ticket.delete. */
    canDeleteTickets(actorId) {
      return canDeleteTickets(actorId);
    },

    /** Whether an actor may change tickets in a project: a machine always, a person who sees it (a member, or an admin) and whose role carries ticket.edit. */
    canChangeTickets(actorId, slug) {
      return canChangeTickets(actorId, slug);
    },

    /** Whether an actor may file tickets in a project: a machine always, a person who sees it (a member, or an admin) and whose role carries ticket.create. */
    canCreateTickets(actorId, slug) {
      return canCreateTickets(actorId, slug);
    },

    /**
     * Change a person's role: the one way a role changes. `by` must be a
     * person who is an admin (`not-admin`); `actor` a person (a machine has
     * no role: `machine-account`); `role` one of the five (`bad-role`). A
     * change that would leave the tracker with no admin is refused
     * (`last-admin`). The check and the write are one transaction, so two
     * admins demoting each other at once cannot both pass. Read back.
     * Answers `{ actor, role }`.
     */
    setRole({ actor, role, by }) {
      if (!ROLE_NAMES.includes(role)) {
        throw new StoreError('bad-role', `a role is ${ROLE_NAMES.join(', ')}, not "${role}".`);
      }
      return transaction(() => {
        requireActor(by, 'the person changing the role');
        if (roleOf(by) !== 'admin') {
          throw new StoreError('not-admin', 'only an admin may change a user\'s role.');
        }
        requireActor(actor, 'the user');
        if (this.getActor(actor).kind !== 'human') {
          throw new StoreError('machine-account', `actor ${actor} is a machine; a machine has no role.`);
        }
        if (roleOf(actor) === 'admin' && role !== 'admin' && adminCount() <= 1) {
          throw new StoreError('last-admin', `${this.getActor(actor).name} is the tracker's only admin; make someone else an admin first, so the tracker is never left with none.`);
        }
        db.prepare('INSERT INTO user_roles (actor, role, set_by, set_at) VALUES (?, ?, ?, ?) ON CONFLICT (actor) DO UPDATE SET role = excluded.role, set_by = excluded.set_by, set_at = excluded.set_at')
          .run(actor, role, by, now());
        if (roleOf(actor) !== role) throw new StoreError('write-failed', `actor ${actor}'s role did not read back as ${role}.`);
        return { actor, role };
      });
    },

    /**
     * A project: its slug, its name, its ticket-id prefix, its operator, and
     * optionally its web address, its logo (an image's web address), its
     * owner (a person), its GitHub repository (`owner/name`) and its alert
     * email and phone. Read back
     * before it is answered.
     */
    createProject({ slug, name, prefix, operator = null, url = null, logo = null, owner = null, repo = null, alertEmail = null, alertPhone = null, createdBy = null }) {
      requireText(slug, "a project's slug");
      requireText(name, "a project's name");
      if (typeof prefix !== 'string' || !/^[A-Z][A-Z0-9]*$/.test(prefix)) {
        throw new StoreError('bad-prefix', `a ticket prefix is capital letters and digits, starting with a letter, not "${prefix}".`);
      }
      if (operator != null) requireActor(operator, 'the operator');
      if (createdBy != null) requireActor(createdBy, 'the creator');
      const address = optionalAddress(url, "a project's web address");
      const image = optionalAddress(logo, "a project's logo");
      const repository = optionalRepo(repo);
      const email = optionalAlertEmail(alertEmail);
      const phone = optionalAlertPhone(alertPhone);
      if (owner != null && this.getActor(requireActor(owner, 'the owner')).kind !== 'human') {
        throw new StoreError('bad-owner', `the owner must be a person; actor ${owner} is a machine.`);
      }
      try {
        db.prepare('INSERT INTO projects (slug, name, prefix, operator, url, logo, owner, repo, alert_email, alert_phone) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(slug, name, prefix, operator, address, image, owner, repository, email, phone);
      } catch (err) {
        if (/UNIQUE/.test(err.message)) {
          throw new StoreError('duplicate-project', `a project with slug "${slug}" or prefix "${prefix}" already exists.`);
        }
        throw err;
      }
      const made = this.getProject(slug);
      const wanted = { slug, name, prefix, operator, url: address, logo: image, owner, repo: repository, alertEmail: email, alertPhone: phone, overview: null, handOverEmail: false, supabaseUrl: null };
      if (!made || Object.keys(wanted).some((k) => made[k] !== wanted[k])) {
        throw new StoreError('write-failed', `project "${slug}" did not read back as written.`);
      }
      // Its creator, owner and operator (each when a person) are its first members.
      for (const id of [createdBy, owner, operator]) joinIfPerson(slug, id, createdBy);
      ensureAdmin();
      return made;
    },

    /**
     * Change a project's name, web address, logo, owner, GitHub repository,
     * alert email, alert phone, overview or Hand-Over Email switch: only the fields
     * given change. Its slug, prefix and operator are refused, never
     * changed. Read back before it is answered.
     */
    updateProject(slug, changes = {}) {
      const project = this.getProject(slug);
      if (!project) throw new StoreError('unknown-project', `no project "${slug}".`);
      const fields = Object.keys(changes);
      const fixed = fields.filter((k) => !PROJECT_CHANGEABLE.includes(k));
      if (fixed.length) {
        throw new StoreError('not-changeable',
          `a project's ${fixed.join(', ')} cannot be changed; only its ${PROJECT_CHANGEABLE.join(', ')} can.`);
      }
      const wanted = { ...project };
      if ('name' in changes) {
        requireText(changes.name, "a project's name");
        wanted.name = changes.name;
      }
      if ('url' in changes) wanted.url = optionalAddress(changes.url, "a project's web address");
      if ('logo' in changes) wanted.logo = optionalAddress(changes.logo, "a project's logo");
      if ('repo' in changes) wanted.repo = optionalRepo(changes.repo);
      if ('alertEmail' in changes) wanted.alertEmail = optionalAlertEmail(changes.alertEmail);
      if ('alertPhone' in changes) wanted.alertPhone = optionalAlertPhone(changes.alertPhone);
      if ('overview' in changes) wanted.overview = optionalOverview(changes.overview);
      if ('handOverEmail' in changes) wanted.handOverEmail = requireSwitch(changes.handOverEmail);
      if ('supabaseUrl' in changes) wanted.supabaseUrl = optionalSupabaseAddress(changes.supabaseUrl);
      if ('owner' in changes) {
        const owner = changes.owner ?? null;
        if (owner != null && this.getActor(requireActor(owner, 'the owner')).kind !== 'human') {
          throw new StoreError('bad-owner', `the owner must be a person; actor ${owner} is a machine.`);
        }
        wanted.owner = owner;
      }
      const r = db.prepare('UPDATE projects SET name = ?, url = ?, logo = ?, owner = ?, repo = ?, alert_email = ?, alert_phone = ?, overview = ?, handover_email = ?, supabase_url = ? WHERE slug = ?')
        .run(wanted.name, wanted.url, wanted.logo, wanted.owner, wanted.repo, wanted.alertEmail, wanted.alertPhone, wanted.overview, wanted.handOverEmail ? 1 : 0, wanted.supabaseUrl, slug);
      const saved = this.getProject(slug);
      if (num(r.changes) !== 1 || !saved || Object.keys(wanted).some((k) => saved[k] !== wanted[k])) {
        throw new StoreError('write-failed', `project "${slug}" did not read back as changed.`);
      }
      // A new owner is always a member.
      joinIfPerson(slug, saved.owner, null);
      return saved;
    },

    /**
     * Delete a project that holds no tickets and no context documents. One
     * with tickets is refused (`has-tickets`, with their count), one with
     * documents likewise (`has-docs`, with theirs), and nothing is removed.
     * The counts and the delete are one transaction. Answers `{ slug, prefix }`.
     */
    deleteProject(slug) {
      return transaction(() => {
        const project = this.getProject(slug);
        if (!project) throw new StoreError('unknown-project', `no project "${slug}".`);
        const tickets = num(db.prepare('SELECT COUNT(*) AS n FROM tickets WHERE project = ?').get(slug).n);
        if (tickets > 0) {
          const err = new StoreError('has-tickets',
            `${project.prefix} has ${tickets} ticket${tickets === 1 ? '' : 's'}; a project with tickets cannot be deleted.`);
          err.tickets = tickets;
          throw err;
        }
        const docs = num(db.prepare('SELECT COUNT(*) AS n FROM project_docs WHERE project = ?').get(slug).n);
        if (docs > 0) {
          const err = new StoreError('has-docs',
            `${project.prefix} has ${docs} context document${docs === 1 ? '' : 's'}; remove ${docs === 1 ? 'it' : 'them'} on the Docs page before deleting the project.`);
          err.docs = docs;
          throw err;
        }
        db.prepare('DELETE FROM project_members WHERE project = ?').run(slug);
        // Its pipeline controls and their change log go with it: a project
        // made later under the same slug starts from the defaults.
        db.prepare('DELETE FROM pipeline_settings WHERE project = ?').run(slug);
        db.prepare('DELETE FROM pipeline_setting_changes WHERE project = ?').run(slug);
        db.prepare('DELETE FROM project_lanes WHERE project = ?').run(slug);
        db.prepare('DELETE FROM project_releases WHERE project = ?').run(slug);
        db.prepare('DELETE FROM pr_files WHERE project = ?').run(slug);
        db.prepare('DELETE FROM next_suggestion_runs WHERE project = ?').run(slug);
        db.prepare('DELETE FROM health_reports WHERE project = ?').run(slug);
        db.prepare('DELETE FROM production_sql_texts WHERE project = ?').run(slug);
        db.prepare('DELETE FROM sql_marks WHERE project = ?').run(slug);
        // Its weekly progress reports (tracker/progressReport.mjs) are about this project only.
        db.prepare('DELETE FROM top_developments WHERE project = ?').run(slug);
        db.prepare('DELETE FROM progress_reports WHERE project = ?').run(slug);
        db.prepare('DELETE FROM weekly_digests WHERE project = ?').run(slug);
        // Its topics go too: there is no other way to remove them yet.
        db.prepare('DELETE FROM topics WHERE project = ?').run(slug);
        // And its saved tags, for the same reason.
        db.prepare('DELETE FROM project_tags WHERE project = ?').run(slug);
        // And its Tasks by Day annotations, so a project made later under the same slug starts clean.
        db.prepare('DELETE FROM day_annotations WHERE project = ?').run(slug);
        // And its API usage rows (the API Usage report): they are about this project only.
        db.prepare('DELETE FROM api_usage WHERE project = ?').run(slug);
        const r = db.prepare('DELETE FROM projects WHERE slug = ?').run(slug);
        if (num(r.changes) !== 1 || this.getProject(slug)) {
          throw new StoreError('write-failed', `project "${slug}" was not deleted.`);
        }
        return { slug: project.slug, prefix: project.prefix };
      });
    },

    /**
     * A project's members, by name: `{ id, name, addedAt, addedBy }`, addedBy
     * `{ id, name }` or null (made a member by the tracker itself: the first
     * fill, or as the project's owner or operator). Null for an unknown project.
     */
    listMembers(slug) {
      if (!db.prepare('SELECT 1 FROM projects WHERE slug = ?').get(slug)) return null;
      return db.prepare(`SELECT a.id, a.name, m.added_at, b.id AS by_id, b.name AS by_name
          FROM project_members m JOIN actors a ON a.id = m.actor LEFT JOIN actors b ON b.id = m.added_by
          WHERE m.project = ? AND a.kind = 'human' ORDER BY a.name COLLATE NOCASE, a.id`).all(slug)
        .map((r) => ({ id: num(r.id), name: r.name, addedAt: r.added_at, addedBy: r.by_id == null ? null : { id: num(r.by_id), name: r.by_name } }));
    },

    /** The projects a person is a member of, by slug: `{ slug, name }`. Empty for a machine or an unknown id. */
    projectsOf(actorId) {
      return db.prepare(`SELECT p.slug, p.name FROM project_members m JOIN projects p ON p.slug = m.project
          JOIN actors a ON a.id = m.actor WHERE m.actor = ? AND a.kind = 'human' ORDER BY p.slug`).all(actorId)
        .map((r) => ({ slug: r.slug, name: r.name }));
    },

    /**
     * The projects an actor may see and work on, by slug, in slug order: every
     * project for a machine (a loop works its own project's queue, so a
     * machine's reads are never narrowed) and for an admin (so nobody is ever
     * shut out of a project); only the ones they are a member of for any
     * other person. Empty for an unknown id.
     */
    projectsVisibleTo(actorId) {
      const row = db.prepare('SELECT kind FROM actors WHERE id = ?').get(actorId);
      if (!row) return [];
      if (row.kind !== 'human' || roleOf(actorId) === 'admin') {
        return db.prepare('SELECT slug FROM projects ORDER BY slug').all().map((r) => r.slug);
      }
      return db.prepare('SELECT project FROM project_members WHERE actor = ? ORDER BY project').all(actorId).map((r) => r.project);
    },

    /** Whether an actor sees every project (a machine, or an admin) rather than only their own. False for an unknown id. */
    seesEveryProject(actorId) {
      const row = db.prepare('SELECT kind FROM actors WHERE id = ?').get(actorId);
      return Boolean(row) && (row.kind !== 'human' || roleOf(actorId) === 'admin');
    },

    /**
     * Make a person a member of a project. `by` must be an admin
     * (`not-admin`); the member a person (`machine-account`), not one already
     * (`already-member`). The check and the write are one transaction. Read
     * back. Answers `{ project, actor }`.
     */
    addMember({ project, actor, by }) {
      return transaction(() => {
        const p = checkMemberChange(project, actor, by, 'adding');
        if (isMember(p.slug, actor)) {
          throw new StoreError('already-member', `${this.getActor(actor).name} is already a member of ${p.name}.`);
        }
        joinIfPerson(p.slug, actor, by);
        return { project: p.slug, actor };
      });
    },

    /**
     * Take a person off a project. `by` must be an admin (`not-admin`); the
     * project's owner and operator are refused (`required-member`), and so is
     * someone who is not a member (`not-member`). The check and the delete
     * are one transaction. Read back. Answers `{ project, actor }`.
     */
    removeMember({ project, actor, by }) {
      return transaction(() => {
        const p = checkMemberChange(project, actor, by, 'removing');
        const name = this.getActor(actor).name;
        const roles = [p.owner != null && num(p.owner) === actor ? 'owner' : null, p.operator != null && num(p.operator) === actor ? 'operator' : null].filter(Boolean);
        if (roles.length) {
          throw new StoreError('required-member', `${name} is ${p.name}'s ${roles.join(' and ')}, who is always a member${roles.includes('operator') ? '' : '; name another owner first'}.`);
        }
        if (!isMember(p.slug, actor)) throw new StoreError('not-member', `${name} is not a member of ${p.name}.`);
        db.prepare('DELETE FROM project_members WHERE project = ? AND actor = ?').run(p.slug, actor);
        if (isMember(p.slug, actor)) throw new StoreError('write-failed', `${name} is still a member of ${p.name} when read back.`);
        return { project: p.slug, actor };
      });
    },

    getProject(slug) {
      return projectFromRow(db.prepare('SELECT * FROM projects WHERE slug = ?').get(slug));
    },

    /** Every project, by slug: Dane's page lists what waits on him across all of them. */
    listProjects() {
      return db.prepare('SELECT * FROM projects ORDER BY slug').all().map(projectFromRow);
    },

    /** Each project's place in the list, oldest first (1 is the first project made): a Map of slug to place. */
    projectPlaces() {
      return new Map(db.prepare('SELECT slug FROM projects ORDER BY rowid').all().map((r, i) => [r.slug, i + 1]));
    },

    /** File a ticket. Its id is the project's prefix and next number. */
    fileTicket(fields) {
      const checked = checkNewTicket(fields);
      const suggestion = fields.suggestion ?? null;
      return transaction(() => {
        const ticket = insertTicket(checked, now(), null);
        // A refused mark throws, which takes the ticket back out with it.
        return suggestion ? markSuggested(ticket.id, suggestion) : ticket;
      });
    },

    /**
     * Copy a ticket into another project: its name, description, priority,
     * tags, type and who started it, as a new ticket in `Requested` there, unassigned, filed by
     * `actor`, with one comment on the copy naming the ticket it came from.
     * The original is only read: no field, version, event or comment of it
     * changes. Copying into the ticket's own project is refused.
     */
    cloneTicket(id, { project, actor }) {
      return transaction(() => {
        const from = ticketFromRow(requireTicketRow(id));
        if (!this.getProject(project)) throw new StoreError('unknown-project', `no project "${project}".`);
        if (project === from.project) {
          throw new StoreError('same-project', `ticket ${from.id} is already in project "${project}"; copy it into another one.`);
        }
        const at = now();
        const copy = insertTicket(checkNewTicket({
          project, actor, name: from.name, description: from.description,
          status: 'requested', priority: from.priority, tags: from.tags,
          type: from.type, startedBy: from.startedBy,
        }), at, null);
        const source = this.getProject(from.project);
        insertComment({ ticket: copy.id, author: actor, body: `Copied from ${from.id} in ${source.name}.`, parent: null }, at);
        return copy;
      });
    },

    /**
     * Move a ticket into another project with everything on it: it gets the
     * target project's next id and keeps its name, description, status,
     * priority, tags, assignee, type, loop note, created time, comments
     * (authors and times), events, attachments, seen marks and pull request
     * files, all re-pointed at the new id. Its place in the old queue and its
     * topics (each topic belongs to one project) do not travel; the answer
     * names the topics dropped. A tag the target project does not have is
     * saved there first, with the old project's description for it. The old
     * id goes in `moved_ids`, so it still finds the ticket (movedId), and any
     * old id that already led to this ticket (an earlier move, an import) is
     * pointed at the new one. One `moved` event records the old id and the
     * new. Refused, with nothing changed: an unknown ticket, project or
     * actor, the same project (`same-project`), and an actor who cannot
     * change tickets in both projects (`cannot-edit`). Read back inside the
     * transaction (`write-failed`). Answers `{ ticket, from, droppedTopics,
     * addedTags }`.
     */
    moveTicket(id, { project, actor }) {
      return transaction(() => {
        requireActor(actor, 'the actor');
        const row = requireTicketRow(id);
        const from = ticketFromRow(row);
        const target = this.getProject(project);
        if (!target) throw new StoreError('unknown-project', `no project "${project}".`);
        if (target.slug === from.project) {
          throw new StoreError('same-project', `ticket ${from.id} is already in project "${target.slug}"; nothing was moved.`);
        }
        for (const slug of [from.project, target.slug]) {
          if (!canChangeTickets(actor, slug)) {
            throw new StoreError('cannot-edit', `${this.getActor(actor).name} cannot change tickets in project "${slug}", so ${from.id} was not moved.`);
          }
        }
        const counts = (ticket) => Object.fromEntries(MOVED_WITH_TICKET.map((t) => [t, num(db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE ticket = ?`).get(ticket).n)]));
        const before = counts(from.id);
        const droppedTopics = topicIdsOf(from.id);
        const at = now();
        const addedTags = [];
        const have = new Set(this.listTags(target.slug).map((t) => t.name.toLowerCase()));
        for (const tag of from.tags) {
          if (have.has(tag.toLowerCase())) continue;
          const saved = db.prepare('SELECT description FROM project_tags WHERE project = ? AND name = ? ORDER BY created_at, id').get(from.project, tag);
          db.prepare('INSERT INTO project_tags (project, name, description, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
            .run(target.slug, tag, saved?.description ?? '', actor, at);
          have.add(tag.toLowerCase());
          addedTags.push(tag);
        }
        const number = num(db.prepare('SELECT next_number FROM projects WHERE slug = ?').get(target.slug).next_number);
        const newId = `${target.prefix}-${number}`;
        db.prepare('UPDATE projects SET next_number = ? WHERE slug = ?').run(number + 1, target.slug);
        db.prepare(
          `INSERT INTO tickets (id, project, number, name, description, status, priority, tags, assignee, loop_note, type, started_by, outcome, created_at, updated_at, version, place, suggest_run, suggest_at, suggest_places)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
        ).run(newId, target.slug, number, row.name, row.description, row.status, row.priority, row.tags, row.assignee, row.loop_note,
          row.type ?? null, row.started_by ?? null, row.outcome ?? null, row.created_at, at, num(row.version) + 1,
          row.suggest_run ?? null, row.suggest_at ?? null, row.suggest_places ?? null);
        for (const t of MOVED_WITH_TICKET) db.prepare(`UPDATE ${t} SET ticket = ? WHERE ticket = ?`).run(newId, from.id);
        db.prepare('DELETE FROM ticket_topics WHERE ticket = ?').run(from.id);
        db.prepare("UPDATE imported_ids SET new_id = ? WHERE kind = 'ticket' AND new_id = ?").run(newId, from.id);
        db.prepare('UPDATE moved_ids SET new_id = ? WHERE new_id = ?').run(newId, from.id);
        db.prepare('INSERT INTO moved_ids (old_id, new_id, from_project, to_project, actor, at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(from.id, newId, from.project, target.slug, actor, at);
        writeEvent(newId, actor, 'moved', from.id, newId, at);
        const gone = db.prepare('DELETE FROM tickets WHERE id = ?').run(from.id);
        if (num(gone.changes) !== 1) throw new StoreError('write-failed', `ticket ${from.id} was not taken out of ${from.project}; nothing was moved.`);

        const moved = ticketFromRow(ticketRow(newId));
        const after = counts(newId);
        after.events -= 1;
        const same = moved && moved.project === target.slug && moved.name === from.name && moved.status === from.status
          && JSON.stringify(moved.tags) === JSON.stringify(from.tags)
          && MOVED_WITH_TICKET.every((t) => after[t] === before[t])
          && !ticketRow(from.id) && this.movedId(from.id) === newId;
        if (!same) throw new StoreError('write-failed', `ticket ${from.id} did not read back whole as ${newId}; nothing was moved.`);
        return { ticket: moved, from: from.id, droppedTopics, addedTags };
      });
    },

    /**
     * The id a moved ticket has now, following every later move, or null
     * for an id that was never moved away.
     */
    movedId(oldId) {
      const row = db.prepare('SELECT new_id FROM moved_ids WHERE old_id = ?').get(String(oldId ?? ''));
      return row ? row.new_id : null;
    },

    /** One ticket, or null. */
    getTicket(id) {
      return ticketFromRow(ticketRow(id));
    },

    /** A project's tickets in filing order; `status` filters, `open` drops Live. */
    listTickets(project, { status, open = false } = {}) {
      const where = ['project = ?'];
      const params = [project];
      if (status != null) {
        where.push('status = ?');
        params.push(canonicalStatus(status));
      }
      if (open) {
        where.push(`status NOT IN (${TERMINAL_STATUSES.map(() => '?').join(', ')})`);
        params.push(...TERMINAL_STATUSES);
      }
      return db.prepare(`SELECT * FROM tickets WHERE ${where.join(' AND ')} ORDER BY number`)
        .all(...params).map(ticketFromRow);
    },

    /**
     * Change a ticket's fields. `ifStatus` / `ifVersion` guard the write:
     * if the ticket no longer matches, nothing is written and the answer is
     * `{ ok: false, refused: 'moved', status, version }`. On success the
     * answer is `{ ok: true, ticket, changed }`, read back inside the same
     * transaction. Fields given with their current value are not changes:
     * no version bump, no event.
     */
    changeTicket(id, { actor, ifStatus, ifVersion, topics, ...fields }) {
      const unknown = Object.keys(fields).filter((k) => !(k in CHANGEABLE));
      if (unknown.length) {
        throw new StoreError('bad-field', `cannot change ${unknown.join(', ')}; changeable: ${[...Object.keys(CHANGEABLE), 'topics'].join(', ')}.`);
      }
      // Topics live in their own link table, not a ticket column.
      const wantedTopics = topics === undefined ? undefined : canonicalTopicIds(topics);
      const wanted = {};
      for (const [key, value] of Object.entries(fields)) {
        if (value === undefined) continue;
        const column = CHANGEABLE[key];
        if (column === 'status') wanted[column] = canonicalStatus(value);
        else if (column === 'priority') wanted[column] = canonicalPriority(value);
        else if (column === 'tags') wanted[column] = canonicalTags(value);
        else if (column === 'name') wanted[column] = requireText(value, "a ticket's name");
        else if (column === 'assignee') wanted[column] = value;
        else if (column === 'type' || column === 'started_by' || column === 'outcome') wanted[column] = canonicalClass(key, value);
        else wanted[column] = String(value ?? '');
      }
      const guardStatus = ifStatus === undefined ? undefined : canonicalStatus(ifStatus);
      if (ifVersion !== undefined && !Number.isInteger(ifVersion)) {
        throw new StoreError('bad-guard', `ifVersion must be a whole number, not "${ifVersion}".`);
      }

      return transaction(() => {
        requireActor(actor, 'the actor');
        if (wanted.assignee != null) requireActor(wanted.assignee, 'the assignee');
        const row = requireTicketRow(id);
        const version = num(row.version);
        if ((guardStatus !== undefined && row.status !== guardStatus)
            || (ifVersion !== undefined && version !== ifVersion)) {
          return { ok: false, refused: 'moved', ticket: row.id, status: row.status, version };
        }
        // Only a closed ticket has an ending (lib/ticketClass.js): one set on
        // an open ticket is refused, and a ticket reopened loses the ending it
        // had, in the same write, so no open ticket ever reads as ended.
        const statusAfter = wanted.status ?? row.status;
        requireClosedForOutcome(wanted.outcome !== undefined ? wanted.outcome : null, statusAfter, row.id);
        if (wanted.outcome === undefined && row.outcome != null && !TERMINAL_STATUSES.includes(statusAfter)) wanted.outcome = null;
        const changed = Object.keys(wanted).filter((column) => {
          const before = column === 'assignee' ? num(row[column]) : row[column];
          return before !== wanted[column];
        });
        let topicsBefore = null;
        if (wantedTopics !== undefined) {
          for (const topic of wantedTopics) {
            const owner = db.prepare('SELECT project FROM topics WHERE id = ?').get(topic);
            if (!owner || owner.project !== row.project) {
              throw new StoreError('bad-topic', `topic ${topic} is not a topic of ${row.id}'s project; nothing was saved.`);
            }
          }
          topicsBefore = topicIdsOf(row.id);
        }
        const topicsChanged = topicsBefore != null && JSON.stringify(topicsBefore) !== JSON.stringify(wantedTopics);
        if (!changed.length && !topicsChanged) return { ok: true, ticket: ticketFromRow(row), changed };

        const at = now();
        const sets = changed.map((column) => `${column} = ?`);
        const r = db.prepare(
          `UPDATE tickets SET ${[...sets, 'updated_at = ?'].join(', ')}, version = version + 1 WHERE id = ? AND version = ?`,
        ).run(...changed.map((c) => wanted[c]), at, row.id, version);
        if (num(r.changes) !== 1) {
          // Cannot happen while the write lock is held; if it ever does, say so.
          throw new StoreError('write-failed', `ticket ${row.id} was not updated.`);
        }
        for (const column of changed) {
          writeEvent(row.id, actor, column, eventValue(column, row[column]), eventValue(column, wanted[column]), at);
        }
        if (topicsChanged) {
          db.prepare('DELETE FROM ticket_topics WHERE ticket = ?').run(row.id);
          const link = db.prepare('INSERT INTO ticket_topics (ticket, topic) VALUES (?, ?)');
          for (const topic of wantedTopics) link.run(row.id, topic);
          if (JSON.stringify(topicIdsOf(row.id)) !== JSON.stringify(wantedTopics)) {
            throw new StoreError('write-failed', `ticket ${row.id}'s topics did not read back as saved.`);
          }
          writeEvent(row.id, actor, 'topics', JSON.stringify(topicsBefore), JSON.stringify(wantedTopics), at);
        }
        const after = ticketFromRow(ticketRow(row.id));
        if (after.version !== version + 1) {
          throw new StoreError('write-failed', `ticket ${row.id} read back at version ${after.version}, expected ${version + 1}.`);
        }
        return {
          ok: true,
          ticket: after,
          changed: [
            ...changed.map((c) => Object.keys(CHANGEABLE).find((k) => CHANGEABLE[k] === c)),
            ...(topicsChanged ? ['topics'] : []),
          ],
        };
      });
    },

    /**
     * Put tickets in order in their queue: `ids[0]` gets place 1, `ids[1]`
     * place 2, and so on, all in one transaction (all or none). Every id must
     * be a ticket of `project`, named once; anything else is refused with
     * `bad-order` and nothing changes. Each ticket whose place moves gets a
     * version bump and a `place` event, as a priority change does; one
     * already in its place is left alone. The project's other placed
     * tickets nobody has started (`Requested`, `Queued`) follow on, n+1,
     * n+2 ..., in the order they already had (place, then oldest), so the
     * others adjust and no two waiting tickets share a place; an unplaced
     * ticket not named stays unplaced, and a started ticket not named is
     * not touched at all (no version bump, no event). Answers
     * `{ project, tickets, changed }`: the named tickets read back in the
     * order given, and the ids that moved (named or not).
     */
    orderTickets(project, { ids, actor }) {
      const slug = String(project ?? '');
      if (!Array.isArray(ids) || !ids.length) {
        throw new StoreError('bad-order', 'name the tickets to put in order, as a list of ids, first place first.');
      }
      const given = ids.map((id) => String(id ?? '').trim());
      const seen = new Set();
      for (const id of given) {
        if (!id) throw new StoreError('bad-order', 'a ticket id in the list is empty; nothing was changed.');
        if (seen.has(id.toUpperCase())) throw new StoreError('bad-order', `ticket ${id} is named twice; nothing was changed.`);
        seen.add(id.toUpperCase());
      }
      return transaction(() => {
        requireActor(actor, 'the actor');
        if (!db.prepare('SELECT 1 FROM projects WHERE slug = ?').get(slug)) {
          throw new StoreError('unknown-project', `no project "${slug}".`);
        }
        const rows = given.map((id) => {
          const row = ticketRow(id) ?? ticketRow(id.toUpperCase());
          if (!row || row.project !== slug) {
            throw new StoreError('bad-order', `${id} is not a ticket of project "${slug}"; nothing was changed.`);
          }
          return row;
        });
        // The rest of the project's placed tickets nobody has started, in
        // their current order, follow the named ones: "the others adjust",
        // in Dane's words. A started ticket (Building, In review, Live ...)
        // keeps its old place untouched: rewriting it would bump its version
        // (a lane's or the page's guarded write on it then fails) and its
        // updated_at, which pulse, wip-check and the pipeline pause read as
        // its time in the stage.
        const named = new Set(rows.map((row) => row.id));
        const unstarted = DELETABLE.map(() => '?').join(', ');
        const others = db.prepare(`SELECT * FROM tickets WHERE project = ? AND place IS NOT NULL AND status IN (${unstarted}) ORDER BY place, created_at, number`)
          .all(slug, ...DELETABLE)
          .filter((row) => !named.has(row.id));
        const all = [...rows, ...others];
        const at = now();
        const changed = [];
        all.forEach((row, i) => {
          const place = i + 1;
          if (num(row.place) === place) return;
          const version = num(row.version);
          const r = db.prepare('UPDATE tickets SET place = ?, updated_at = ?, version = version + 1 WHERE id = ? AND version = ?')
            .run(place, at, row.id, version);
          if (num(r.changes) !== 1) throw new StoreError('write-failed', `ticket ${row.id} was not updated.`);
          writeEvent(row.id, actor, 'place', eventValue('place', row.place), String(place), at);
          changed.push(row.id);
        });
        const tickets = rows.map((row, i) => {
          const after = ticketFromRow(ticketRow(row.id));
          if (after.place !== i + 1) {
            throw new StoreError('write-failed', `ticket ${row.id} read back at place ${after.place}, expected ${i + 1}.`);
          }
          return after;
        });
        others.forEach((row, i) => {
          const after = num(ticketRow(row.id).place);
          if (after !== rows.length + i + 1) {
            throw new StoreError('write-failed', `ticket ${row.id} read back at place ${after}, expected ${rows.length + i + 1}.`);
          }
        });
        return { project: slug, tickets, changed };
      });
    },

    /**
     * Delete a ticket nobody has started (`Requested` or `Queued`), with its
     * comments and events. The status check and the delete are one
     * transaction holding the write lock from its first read. Any other
     * status is refused with `not-deletable` (the error carries `status`),
     * an unknown id with `unknown-ticket`; either way nothing is removed.
     * An imported ticket's `imported_ids` rows are kept, so a re-run of the
     * importer still cannot file it again. Answers `{ id, status }`.
     */
    deleteTicket(id, { actor }) {
      return transaction(() => {
        requireActor(actor, 'the actor');
        const row = requireTicketRow(id);
        if (!DELETABLE.includes(row.status)) {
          const err = new StoreError('not-deletable',
            `ticket ${row.id} is "${row.status}": only a ticket nobody has started (${DELETABLE.join(' or ')}) can be deleted.`);
          err.status = row.status;
          throw err;
        }
        db.prepare('DELETE FROM events WHERE ticket = ?').run(row.id);
        db.prepare('DELETE FROM comments WHERE ticket = ?').run(row.id);
        db.prepare('DELETE FROM attachments WHERE ticket = ?').run(row.id);
        db.prepare('DELETE FROM seen_marks WHERE ticket = ?').run(row.id);
        db.prepare('DELETE FROM ticket_topics WHERE ticket = ?').run(row.id);
        db.prepare('DELETE FROM pr_files WHERE ticket = ?').run(row.id);
        const r = db.prepare('DELETE FROM tickets WHERE id = ? AND status = ?').run(row.id, row.status);
        if (num(r.changes) !== 1 || ticketRow(row.id)) {
          throw new StoreError('write-failed', `ticket ${row.id} was not deleted.`);
        }
        return { id: row.id, status: row.status };
      });
    },

    /** Post a comment, or a reply when `parent` names one on the same ticket. */
    postComment({ ticket, author, body, parent = null }) {
      requireText(body, "a comment's body");
      return transaction(() => insertComment({ ticket, author, body, parent }, now()));
    },

    /**
     * The new id an imported thing was given, or null if it was never
     * imported. Ticket ids are text (`<PREFIX>-4`); comment and actor ids come back
     * as numbers.
     */
    importedId({ source, kind, sourceId }) {
      const key = requireImportKey(source, kind, sourceId);
      const id = importedRow(...key);
      if (id == null) return null;
      return kind === 'ticket' ? id : Number(id);
    },

    /** Every map row from one source, in the order they were written. */
    listImportedIds(source) {
      return db.prepare('SELECT source, kind, source_id, new_id FROM imported_ids WHERE source = ? ORDER BY rowid')
        .all(source).map((r) => ({ source: r.source, kind: r.kind, sourceId: r.source_id, newId: r.new_id }));
    },

    /**
     * IMPORT ONLY. File a ticket with its original `createdAt` (and
     * `updatedAt`, default the same) and record `sourceId` against its new id,
     * in one transaction. A source id already imported is refused with
     * `already-imported` and nothing is written.
     */
    importTicket({ source, sourceId, createdAt, updatedAt, ...fields }) {
      const key = requireImportKey(source, 'ticket', sourceId);
      const at = requireTime(createdAt, "a ticket's original time");
      const upd = updatedAt == null ? at : requireTime(updatedAt, "a ticket's original update time");
      const checked = checkNewTicket(fields);
      return transaction(() => {
        refuseIfImported(...key);
        const ticket = insertTicket(checked, at, upd);
        recordImport(...key, ticket.id);
        return ticket;
      });
    },

    /**
     * IMPORT ONLY. Post a comment (or a reply, with `parent`) with its
     * original `createdAt`, and record `sourceId` against its new id, in one
     * transaction. The body is stored exactly as given.
     */
    importComment({ source, sourceId, createdAt, ticket, author, body, parent = null }) {
      const key = requireImportKey(source, 'comment', sourceId);
      const at = requireTime(createdAt, "a comment's original time");
      requireText(body, "a comment's body");
      return transaction(() => {
        refuseIfImported(...key);
        const comment = insertComment({ ticket, author, body, parent }, at);
        recordImport(...key, comment.id);
        return comment;
      });
    },

    /**
     * IMPORT ONLY. The actor that stands for `sourceId` (a person or a
     * machine in the old tracker), created on first use and found again on
     * every later run.
     */
    importActor({ source, sourceId, kind, name }) {
      const key = requireImportKey(source, 'actor', sourceId);
      return transaction(() => {
        const known = importedRow(...key);
        if (known != null) return this.getActor(Number(known));
        const actor = this.createActor({ kind, name });
        recordImport(...key, actor.id);
        return actor;
      });
    },

    /**
     * IMPORT ONLY. Record an actor that already exists (one made by
     * tracker/signins.mjs) as the one standing for `sourceId`, so a later
     * import finds it instead of making a second. Answers `'recorded'`, or
     * `'already'` when it is already that actor's; a key that maps to a
     * different actor is refused with `already-imported`.
     */
    adoptImportedActor({ source, sourceId, actor }) {
      const key = requireImportKey(source, 'actor', sourceId);
      return transaction(() => {
        requireActor(actor, 'the adopted actor');
        const known = importedRow(...key);
        if (known != null && Number(known) === actor) return 'already';
        recordImport(...key, actor);
        return 'recorded';
      });
    },

    /** Every stage's colour that is set, by its stored status: `{ queued: '#2b9cf2' }`. */
    stageColours() {
      return Object.fromEntries(db.prepare('SELECT status, colour FROM stage_colours ORDER BY status').all()
        .map((r) => [r.status, r.colour]));
    },

    /**
     * Set or clear stage colours: `{ Queued: '#2b9cf2', Live: null }`, any
     * spelling of a status; a stage not named is left as it is. Every value
     * is checked before anything is written, so one bad one writes nothing.
     * The result is read back in the same transaction and answered.
     */
    setStageColours(colours) {
      if (!colours || typeof colours !== 'object' || Array.isArray(colours)) {
        throw new StoreError('bad-colour', 'the colours must be an object of status to #rrggbb (or null to clear).');
      }
      const wanted = Object.entries(colours).map(([status, colour]) => {
        const s = canonicalStatus(status);
        return [s, canonicalColour(colour, s)];
      });
      return transaction(() => {
        for (const [status, colour] of wanted) {
          if (colour === null) db.prepare('DELETE FROM stage_colours WHERE status = ?').run(status);
          else db.prepare('INSERT INTO stage_colours (status, colour) VALUES (?, ?) ON CONFLICT (status) DO UPDATE SET colour = excluded.colour').run(status, colour);
        }
        const after = this.stageColours();
        for (const [status, colour] of wanted) {
          if ((after[status] ?? null) !== colour) {
            throw new StoreError('write-failed', `the colour for ${DISPLAY[status]} read back as ${after[status] ?? 'none'}, not ${colour ?? 'none'}.`);
          }
        }
        return after;
      });
    },

    /**
     * What the system costs, one amount per calendar month (Mountain time)
     * from MONTHLY_COST_FIRST: `{ first, current, next, months: [{ month,
     * amount, copied }] }`, oldest first. A month that has begun with no
     * amount takes the month before's, saved as a real amount (`copied`),
     * every missing month up to the current one in order, read back; with
     * nothing saved yet nothing is copied. Months already saved are never
     * changed by this.
     */
    monthlyCosts() {
      const current = mountainMonth(now());
      return transaction(() => {
        const rows = () => db.prepare('SELECT month, amount, copied FROM monthly_costs ORDER BY month').all();
        const saved = rows();
        if (saved.length) {
          const have = new Set(saved.map((r) => r.month));
          const byMonth = new Map(saved.map((r) => [r.month, r.amount]));
          let carried = saved[0].amount;
          const wanted = [];
          for (let m = saved[0].month; m <= current; m = monthAfter(m)) {
            if (have.has(m)) carried = byMonth.get(m);
            else wanted.push([m, carried]);
          }
          for (const [month, amount] of wanted) {
            db.prepare('INSERT INTO monthly_costs (month, amount, copied, at) VALUES (?, ?, 1, ?)').run(month, amount, now());
          }
          const after = new Map(rows().map((r) => [r.month, r.amount]));
          for (const [month, amount] of wanted) {
            if (after.get(month) !== amount) throw new StoreError('write-failed', `the cost for ${month} read back as ${after.get(month) ?? 'none'}, not ${amount}.`);
          }
        }
        return { first: MONTHLY_COST_FIRST, current, next: monthAfter(current), months: rows().map((r) => ({ month: r.month, amount: r.amount, copied: r.copied === 1 })) };
      });
    },

    /**
     * Set one month's cost: `month` 'YYYY-MM' from MONTHLY_COST_FIRST to
     * next month, `amount` a number from 0 to 1,000,000 with at most two
     * decimals. Checked before anything is written; read back, and the
     * months as stored are answered (see monthlyCosts).
     */
    setMonthlyCost(month, amount) {
      const next = monthAfter(mountainMonth(now()));
      if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month < MONTHLY_COST_FIRST || month > next) {
        throw new StoreError('bad-month', `the month must be YYYY-MM from ${MONTHLY_COST_FIRST} to ${next}, not "${month}".`);
      }
      if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > MONTHLY_COST_MAX || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) {
        throw new StoreError('bad-amount', `the amount must be a number from 0 to ${MONTHLY_COST_MAX.toLocaleString('en-US')} with at most two decimals, not "${amount}".`);
      }
      const kept = Math.round(amount * 100) / 100;
      transaction(() => {
        db.prepare('INSERT INTO monthly_costs (month, amount, copied, at) VALUES (?, ?, 0, ?) ON CONFLICT (month) DO UPDATE SET amount = excluded.amount, copied = 0, at = excluded.at').run(month, kept, now());
        const back = db.prepare('SELECT amount FROM monthly_costs WHERE month = ?').get(month);
        if (back?.amount !== kept) throw new StoreError('write-failed', `the cost for ${month} read back as ${back?.amount ?? 'none'}, not ${kept}.`);
      });
      return this.monthlyCosts();
    },

    /**
     * Whether an actor may write a Tasks by Day annotation: a person
     * only (a loop never), with a role that may change tickets. For one
     * project, a person who may change tickets there; with `project` null
     * (all projects), a person who sees every project.
     */
    canAnnotate(actorId, project = null) {
      const row = db.prepare('SELECT kind FROM actors WHERE id = ?').get(actorId);
      if (!row || row.kind !== 'human') return false;
      if (project != null) return canChangeTickets(actorId, project);
      return ROLE_PERMISSIONS[roleOf(actorId)]?.includes('ticket.edit') === true && this.seesEveryProject(actorId);
    },

    /**
     * Annotations on the Tasks by Day chart, oldest first, each
     * `{ id, project, date, body, author, authorName, at }` (`project` null
     * for all projects, `date` 'YYYY-MM-DD'). `project` narrows to one
     * project's own and, unless `only` limits the reader, the all-projects
     * ones; null is every one the reader may see. `only` is the reader's
     * project slugs (a Set), or null to see all: a limited reader never
     * gets an all-projects annotation, nor one on a project outside it.
     * `from` and `to` ('YYYY-MM-DD') bound the dates, both ends included.
     */
    listDayAnnotations({ project = null, only = null, from = null, to = null } = {}) {
      const rows = db.prepare(`SELECT a.id, a.project, a.date, a.body, a.author, a.at, COALESCE(p.name, '') AS authorName
        FROM day_annotations a LEFT JOIN actors p ON p.id = a.author ORDER BY a.at, a.id`).all();
      return rows.filter((r) => {
        if (from != null && r.date < from) return false;
        if (to != null && r.date > to) return false;
        if (only != null && (r.project == null || !only.has(r.project))) return false;
        if (project != null && r.project != null && r.project !== project) return false;
        return true;
      });
    },

    /** One annotation as stored, or null. */
    getDayAnnotation(id) {
      return db.prepare('SELECT id, project, date, body, author, at FROM day_annotations WHERE id = ?').get(id) ?? null;
    },

    /**
     * Save one annotation: `date` 'YYYY-MM-DD', `body` plain text, 1 to
     * ANNOTATION_MAX characters once trimmed, `project` a slug or null for
     * all projects. Checked before anything is written; read back, and the
     * stored row answered.
     */
    addDayAnnotation({ project = null, date, body, author }) {
      if (typeof date !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(date) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) {
        throw new StoreError('bad-date', `the date must be YYYY-MM-DD, not "${date}".`);
      }
      const text = typeof body === 'string' ? body.trim() : '';
      if (!text) throw new StoreError('empty-annotation', 'type the annotation first; it cannot be empty.');
      if (text.length > ANNOTATION_MAX) {
        throw new StoreError('annotation-too-long', `an annotation can be at most ${ANNOTATION_MAX.toLocaleString('en-US')} characters; this one is ${text.length.toLocaleString('en-US')}.`);
      }
      if (project != null && !this.getProject(project)) throw new StoreError('unknown-project', `no project "${project}".`);
      return transaction(() => {
        const { lastInsertRowid } = db.prepare('INSERT INTO day_annotations (project, date, body, author, at) VALUES (?, ?, ?, ?, ?)')
          .run(project, date, text, author, now());
        const back = this.getDayAnnotation(Number(lastInsertRowid));
        if (!back || back.body !== text || back.date !== date || back.project !== project) {
          throw new StoreError('write-failed', 'the annotation did not read back as saved.');
        }
        return this.listDayAnnotations().find((r) => r.id === back.id);
      });
    },

    /** Delete one annotation, read back as gone; false when there was none. */
    deleteDayAnnotation(id) {
      return transaction(() => {
        if (!this.getDayAnnotation(id)) return false;
        db.prepare('DELETE FROM day_annotations WHERE id = ?').run(id);
        if (this.getDayAnnotation(id)) throw new StoreError('write-failed', `annotation ${id} was still there after it was deleted.`);
        return true;
      });
    },

    /**
     * A project's pipeline controls, every one, in the order
     * tracker/pipelineControls.mjs lists them: `[{ key, group, kind, label,
     * default, value, isDefault, ... }]`, the stored value or the default.
     */
    pipelineSettings(project) {
      if (!this.getProject(project)) throw new StoreError('unknown-project', `no project "${project}".`);
      const stored = Object.fromEntries(db.prepare('SELECT setting, value FROM pipeline_settings WHERE project = ?').all(String(project))
        .map((r) => [r.setting, r.value]));
      return withValues(stored, this.projectLanes(project));
    },

    /** A project's own lanes, as its door last sent them, in that order; [] for none or no project. */
    projectLanes(project) {
      return db.prepare('SELECT lane FROM project_lanes WHERE project = ? ORDER BY position').all(String(project)).map((r) => r.lane);
    },

    /**
     * Keep `lanes` as the project's own lanes, in place of the list kept
     * before: the project's door sends its config's `projectLanes`. Only a
     * loop sign-in or the project's operator, as a person, may
     * (`not-allowed`); the names are checked with the config's own rule
     * (`bad-lanes`, nothing written). A lane no longer listed loses its
     * stored `paused.<lane>` value. Read back in the same transaction;
     * answers `{ project, lanes, added, removed, changed }`.
     */
    setProjectLanes({ project, lanes, actor }) {
      const problem = projectLanesProblem(lanes);
      if (problem) throw new StoreError('bad-lanes', `the project's lanes: "projectLanes" ${problem}; nothing was stored.`);
      return transaction(() => {
        const p = this.getProject(project);
        if (!p) throw new StoreError('unknown-project', `no project "${project}".`);
        requireActor(actor, 'the sender');
        const who = this.getActor(actor);
        if (who.kind !== 'machine' && p.operator !== who.id) {
          throw new StoreError('not-allowed', `only a loop sign-in or ${p.name}'s operator may say which lanes ${p.name} runs of its own.`);
        }
        const before = this.projectLanes(p.slug);
        const added = lanes.filter((l) => !before.includes(l));
        const removed = before.filter((l) => !lanes.includes(l));
        if (JSON.stringify(before) === JSON.stringify(lanes)) return { project: p.slug, lanes: before, added, removed, changed: false };
        db.prepare('DELETE FROM project_lanes WHERE project = ?').run(p.slug);
        lanes.forEach((lane, i) => db.prepare('INSERT INTO project_lanes (project, lane, position) VALUES (?, ?, ?)').run(p.slug, lane, i + 1));
        // A dropped lane's switch would come back as it was if the lane
        // were listed again later; it starts from the default instead.
        for (const lane of removed) {
          if (!controlOf(`paused.${lane}`)) db.prepare('DELETE FROM pipeline_settings WHERE project = ? AND setting = ?').run(p.slug, `paused.${lane}`);
        }
        const after = this.projectLanes(p.slug);
        if (JSON.stringify(after) !== JSON.stringify(lanes)) {
          throw new StoreError('write-failed', `${p.name}'s lanes read back as ${after.join(', ') || 'none'}, not ${lanes.join(', ') || 'none'}.`);
        }
        return { project: p.slug, lanes: after, added, removed, changed: true };
      });
    },

    /**
     * Change one pipeline control. Only the project's operator, signed in as
     * a person, may (`not-operator` otherwise); the value is checked against
     * its control (`unknown-setting`, `bad-setting`) before anything is read
     * or written. In one transaction: the old value is read, the new one
     * written (no row when it is the default), read back, and one change row
     * logged. Answers `{ setting, from, to, changed }`; `changed` is false,
     * and nothing is written or logged, when the value is already that.
     */
    setPipelineSetting({ project, setting, value, actor }) {
      let to;
      const lanes = this.projectLanes(project);
      try {
        to = checkControl(setting, value, lanes);
      } catch (err) {
        if (err instanceof ControlError) throw new StoreError(err.code, err.message);
        throw err;
      }
      const c = controlOf(setting, lanes);
      return transaction(() => {
        const p = this.getProject(project);
        if (!p) throw new StoreError('unknown-project', `no project "${project}".`);
        requireActor(actor, 'the actor');
        const who = this.getActor(actor);
        if (who.kind !== 'human' || p.operator !== who.id) {
          throw new StoreError('not-operator', `only ${p.name}'s operator, signed in as a person, may change its pipeline controls.`);
        }
        const values = this.pipelineSettings(project);
        const before = values.find((x) => x.key === c.key).value;
        if (before === to) return { setting: c.key, from: before, to, changed: false };
        try {
          checkPair(c.key, to, Object.fromEntries(values.map((x) => [x.key, x.value])));
        } catch (err) {
          if (err instanceof ControlError) throw new StoreError(err.code, err.message);
          throw err;
        }
        if (to === c.default) db.prepare('DELETE FROM pipeline_settings WHERE project = ? AND setting = ?').run(p.slug, c.key);
        else db.prepare('INSERT INTO pipeline_settings (project, setting, value) VALUES (?, ?, ?) ON CONFLICT (project, setting) DO UPDATE SET value = excluded.value').run(p.slug, c.key, to);
        const after = this.pipelineSettings(project).find((x) => x.key === c.key).value;
        if (after !== to) throw new StoreError('write-failed', `the ${c.label} read back as ${after}, not ${to}.`);
        db.prepare('INSERT INTO pipeline_setting_changes (project, setting, from_value, to_value, actor, at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(p.slug, c.key, before, to, who.id, now());
        return { setting: c.key, from: before, to, changed: true };
      });
    },

    /**
     * A project's pipeline control changes, newest first, at most `limit`:
     * `[{ id, setting, label, from, to, actor, at }]`. `label` is the
     * control's name as the page shows it (the key, for one no longer listed).
     */
    pipelineSettingChanges(project, { limit = 200 } = {}) {
      const n = Number.isInteger(limit) && limit > 0 ? limit : 200;
      const lanes = this.projectLanes(project);
      return db.prepare('SELECT * FROM pipeline_setting_changes WHERE project = ? ORDER BY id DESC LIMIT ?').all(String(project), n)
        .map((r) => ({ id: num(r.id), setting: r.setting, label: controlOf(r.setting, lanes)?.label ?? r.setting, from: r.from_value, to: r.to_value, actor: num(r.actor), at: r.at }));
    },

    /**
     * Keep a check's newest health report (lib/healthReport.mjs), in place of
     * the one before under that project and name. Only a loop sign-in may
     * (`not-allowed`). `at` is now; `okAt` is the newest `ok` report's time,
     * kept through later ones. Read back; answers the row healthReports reads.
     */
    recordHealthReport({ project, check, state, note, every, actor }) {
      const read = readHealthReport({ check, state, note, every });
      if (read.problem) throw new StoreError('bad-field', `${read.problem} Nothing was saved.`);
      const r = read.report;
      return transaction(() => {
        if (!this.getProject(project)) throw new StoreError('unknown-project', `no project "${project}".`);
        requireActor(actor, 'the reporter');
        if (this.getActor(actor).kind !== 'machine') throw new StoreError('not-allowed', 'only a loop sign-in reports a check; a person may not.');
        const at = now();
        db.prepare('INSERT INTO health_reports (project, check_name, state, note, every, actor, at, ok_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (project, check_name) DO UPDATE SET state = excluded.state, note = excluded.note, every = excluded.every, actor = excluded.actor, at = excluded.at, ok_at = COALESCE(excluded.ok_at, health_reports.ok_at)')
          .run(String(project), r.check, r.state, r.note, r.every, actor, at, r.state === 'ok' ? at : null);
        const back = this.healthReports(project).find((x) => x.check === r.check);
        if (!back || back.state !== r.state || back.note !== r.note || back.every !== r.every || back.at !== at) {
          throw new StoreError('write-failed', `the "${r.check}" report for ${project} did not read back.`);
        }
        return back;
      });
    },

    /**
     * Remove one check's health report from a project: only that
     * check's row, never another check's or another project's. Only a loop
     * sign-in may (`not-allowed`). Read back that the row is gone; removing a
     * report that was not there succeeds with `cleared: false`.
     */
    forgetHealthReport({ project, check, actor }) {
      const name = typeof check === 'string' ? check.trim() : '';
      if (!name) throw new StoreError('bad-field', 'name the check to clear. Nothing was removed.');
      return transaction(() => {
        const p = this.getProject(project);
        if (!p) throw new StoreError('unknown-project', `no project "${project}".`);
        requireActor(actor, 'the reporter');
        if (this.getActor(actor)?.kind !== 'machine') throw new StoreError('not-allowed', 'only a loop sign-in clears a check\'s report; a person may not.');
        const r = db.prepare('DELETE FROM health_reports WHERE project = ? AND check_name = ?').run(p.slug, name);
        if (this.healthReports(p.slug).some((x) => x.check === name)) throw new StoreError('write-failed', `the "${name}" report for ${p.slug} is still kept.`);
        return { project: p.slug, check: name, cleared: num(r.changes) > 0 };
      });
    },

    /** The 'YYYY-MM-DD' (Mountain time) a project's morning production-SQL text last went, or null. */
    productionSqlTextDay(project) {
      return db.prepare('SELECT day FROM production_sql_texts WHERE project = ?').get(String(project))?.day ?? null;
    },

    /** Keep the day a project's morning production-SQL text went (tracker/productionSqlText.mjs). Read back. */
    recordProductionSqlText(project, day) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day))) throw new StoreError('bad-field', `a day is YYYY-MM-DD, not "${day}".`);
      return transaction(() => {
        if (!this.getProject(project)) throw new StoreError('unknown-project', `no project "${project}".`);
        db.prepare('INSERT INTO production_sql_texts (project, day) VALUES (?, ?) ON CONFLICT (project) DO UPDATE SET day = excluded.day').run(String(project), day);
        if (this.productionSqlTextDay(project) !== day) throw new StoreError('write-failed', `the morning text day for ${project} did not read back.`);
        return day;
      });
    },

    /** A project's checks, each one's newest report, by name: `{ check, state, note, every, by, at, okAt }`. */
    healthReports(project) {
      return db.prepare('SELECT * FROM health_reports WHERE project = ? ORDER BY check_name').all(String(project))
        .map((r) => ({ check: r.check_name, state: r.state, note: r.note, every: num(r.every), by: num(r.actor), at: r.at, okAt: r.ok_at }));
    },

    /**
     * Keep a project's finished next-tasks run (tracker/nextSuggest.mjs)
     * beside the earlier ones, the newest KEPT_SUGGEST_RUNS of them: `state` is `done` with its `suggestions`
     * (`[{ title, description, why }]`) or `failed` with a `message`, and
     * the `type` of task and the `guidance` asked with, when there were. A map
     * run says `shape: 'map'` and, done, keeps its `map` instead. Read
     * back; answers what nextSuggestions reads. Writes no ticket.
     */
    saveNextSuggestions({ project, state, suggestions = null, message = null, type = null, guidance = null, shape = null, map = null, leaveOutOperator = false, at = now() }) {
      if (state !== 'done' && state !== 'failed') throw new StoreError('bad-field', `a finished run is done or failed, not "${state}".`);
      if (shape !== null && shape !== 'map') throw new StoreError('bad-field', `a run's shape is map or none, not "${shape}".`);
      if (state === 'done' && shape === 'map' && (map === null || typeof map !== 'object')) throw new StoreError('bad-field', 'a done map run keeps its map.');
      if (state === 'done' && shape === null && !Array.isArray(suggestions)) throw new StoreError('bad-field', 'a done run keeps its list of suggestions.');
      if (state === 'failed') requireText(message, 'a failed run\'s message');
      return transaction(() => {
        if (!this.getProject(project)) throw new StoreError('unknown-project', `no project "${project}".`);
        // The one answer column holds a task run's list or a map run's map.
        const answer = state === 'done' ? JSON.stringify(shape === 'map' ? map : suggestions) : null;
        db.prepare('INSERT INTO next_suggestion_runs (project, state, suggestions, message, at, type, guidance, shape, left_out) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(String(project), state, answer, state === 'failed' ? message : null, at, type, guidance, shape, leaveOutOperator ? 'operator' : null);
        db.prepare('DELETE FROM next_suggestion_runs WHERE project = ? AND id NOT IN (SELECT id FROM next_suggestion_runs WHERE project = ? ORDER BY id DESC LIMIT ?)')
          .run(String(project), String(project), KEPT_SUGGEST_RUNS);
        const back = this.nextSuggestions(project);
        if (!back || back.state !== state || back.at !== at || (back.type ?? null) !== type || (back.guidance ?? null) !== guidance || (back.shape ?? null) !== shape || Boolean(back.leaveOutOperator) !== Boolean(leaveOutOperator) || JSON.stringify((shape === 'map' ? back.map : back.suggestions) ?? null) !== (answer ?? 'null')) {
          throw new StoreError('write-failed', `the next-tasks run for ${project} did not read back.`);
        }
        return back;
      });
    },

    /**
     * A project's latest finished next-tasks run, `{ id, state, suggestions,
     * message, at }` (suggestions null when it failed, message null when it
     * did not), or null when none was ever kept. A map run also answers
     * `shape: 'map'` and `map`, its suggestions null.
     */
    nextSuggestions(project) {
      const r = db.prepare('SELECT * FROM next_suggestion_runs WHERE project = ? ORDER BY id DESC LIMIT 1').get(String(project));
      return r ? suggestRunFromRow(r) : null;
    },

    /** One kept run's project slug, or null when no such run is kept. */
    suggestRunProject(id) {
      if (!Number.isInteger(id)) return null;
      return db.prepare('SELECT project FROM next_suggestion_runs WHERE id = ?').get(id)?.project ?? null;
    },

    /**
     * Every kept run of a project, newest first, each as nextSuggestions
     * answers it, with each suggestion's `ticket`: the id it was filed as
     * (the id it has now, if it has since moved), or null. A ticket deleted
     * since keeps its id here.
     */
    suggestRuns(project) {
      return db.prepare('SELECT * FROM next_suggestion_runs WHERE project = ? ORDER BY id DESC').all(String(project)).map((r) => {
        const run = suggestRunFromRow(r);
        const filed = JSON.parse(r.filed ?? '{}');
        if (run.suggestions) {
          run.suggestions = run.suggestions.map((s, i) => ({ ...s, ticket: filed[i + 1] ? (this.movedId(filed[i + 1]) ?? filed[i + 1]) : null }));
        }
        return run;
      });
    },

    /**
     * A project's kept task runs as the Reporting page counts them, newest
     * first: `{ at, type, guided, shown, filed }`, `type` the type the run
     * was asked for (null for any), `shown` how many suggestions it listed and
     * `filed` one ending per suggestion that was filed, read from its ticket:
     * `open`, `done` (Live and counted as finished, lib/ticketClass.js),
     * `duplicate`, `wont-do` or `other` (a Test, or a ticket deleted since).
     * One ticket filed for several suggestions answers for each of them. Map
     * runs list nothing that can be filed, so they are left out.
     */
    suggestUse(project) {
      const endingOf = (id) => {
        const row = ticketRow(this.movedId(id) ?? id);
        if (!row) return 'other';
        if (!TERMINAL_STATUSES.includes(row.status)) return 'open';
        if (countsAsFinished(row.outcome)) return 'done';
        return row.outcome === 'duplicate' || row.outcome === 'wont-do' ? row.outcome : 'other';
      };
      return db.prepare('SELECT * FROM next_suggestion_runs WHERE project = ? AND shape IS NULL ORDER BY id DESC').all(String(project)).map((r) => ({
        at: r.at,
        type: r.type ?? null,
        guided: Boolean(r.guidance),
        shown: r.suggestions == null ? 0 : JSON.parse(r.suggestions).length,
        filed: Object.values(JSON.parse(r.filed ?? '{}')).map(endingOf),
      }));
    },

    /**
     * Every open pull request's changed files on a project, by number:
     * `[{ project, number, ticket, repo, head, files, actor, readAt }]`.
     */
    prFiles(project) {
      if (!this.getProject(project)) throw new StoreError('unknown-project', `no project "${project}".`);
      return db.prepare('SELECT * FROM pr_files WHERE project = ? ORDER BY number').all(String(project)).map(prFilesFromRow);
    },

    /** One pull request's record, or null. */
    prFilesOf(project, number) {
      const r = db.prepare('SELECT * FROM pr_files WHERE project = ? AND number = ?').get(String(project), Number(number));
      return r ? prFilesFromRow(r) : null;
    },

    /**
     * Record which files pull request `number` changes, replacing what was
     * kept for it. Refused: an actor who is not a machine (`not-allowed`),
     * a project or ticket that does not exist or a ticket in another
     * project (`unknown-project`, `unknown-ticket`), a number that is not a
     * whole number from 1 (`bad-number`), no repository (`bad-repo`), and
     * files that are not a list of paths (`bad-files`). Read back in the
     * same transaction; answers the record as stored.
     */
    recordPrFiles({ project, number, ticket, repo, head = null, files, actor }) {
      const n = Number(number);
      if (!Number.isInteger(n) || n < 1) throw new StoreError('bad-number', `"${number}" is not a pull request number.`);
      if (typeof repo !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(repo.trim())) throw new StoreError('bad-repo', `"${repo}" is not a GitHub repository (owner/name).`);
      const list = normalFiles(files);
      if (list == null) throw new StoreError('bad-files', 'files must be a list of paths; nothing was stored.');
      if (head != null && (typeof head !== 'string' || !/^[0-9a-f]{7,64}$/i.test(head.trim()))) throw new StoreError('bad-head', `"${head}" is not a commit id.`);
      return transaction(() => {
        const p = this.getProject(project);
        if (!p) throw new StoreError('unknown-project', `no project "${project}".`);
        requireActor(actor, 'the recorder');
        if (this.getActor(actor)?.kind !== 'machine') throw new StoreError('not-allowed', 'only a loop sign-in records which files a pull request changes.');
        const t = this.getTicket(String(ticket ?? '').toUpperCase());
        if (!t || t.project !== p.slug) throw new StoreError('unknown-ticket', `no ticket "${ticket}" in ${p.name}.`);
        const files = JSON.stringify(list);
        const h = head == null ? null : head.trim();
        db.prepare(`INSERT INTO pr_files (project, number, ticket, repo, head, files, actor, read_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (project, number) DO UPDATE SET ticket = excluded.ticket, repo = excluded.repo, head = excluded.head,
            files = excluded.files, actor = excluded.actor, read_at = excluded.read_at`)
          .run(p.slug, n, t.id, repo.trim(), h, files, actor, now());
        const back = this.prFilesOf(p.slug, n);
        if (!back || back.ticket !== t.id || JSON.stringify(back.files) !== files || back.head !== h) {
          throw new StoreError('write-failed', `the files of pull request #${n} did not read back as written.`);
        }
        return back;
      });
    },

    /**
     * Forget pull request `number`'s files (it merged or closed). Only a
     * machine. Answers `{ project, number, forgotten }`, `forgotten` false
     * when there was no record; read back.
     */
    forgetPrFiles({ project, number, actor }) {
      return transaction(() => {
        const p = this.getProject(project);
        if (!p) throw new StoreError('unknown-project', `no project "${project}".`);
        requireActor(actor, 'the recorder');
        if (this.getActor(actor)?.kind !== 'machine') throw new StoreError('not-allowed', 'only a loop sign-in forgets which files a pull request changes.');
        const r = db.prepare('DELETE FROM pr_files WHERE project = ? AND number = ?').run(p.slug, Number(number));
        if (this.prFilesOf(p.slug, number)) throw new StoreError('write-failed', `the files of pull request #${number} are still kept.`);
        return { project: p.slug, number: Number(number), forgotten: num(r.changes) > 0 };
      });
    },

    /**
     * Every release named for a project, newest first:
     * `[{ id, release, actor, at }]`. The first is the one it runs; an empty
     * list means none has been named.
     */
    projectReleases(project) {
      if (!this.getProject(project)) throw new StoreError('unknown-project', `no project "${project}".`);
      return db.prepare('SELECT * FROM project_releases WHERE project = ? ORDER BY id DESC').all(String(project))
        .map((r) => ({ id: num(r.id), release: r.release, actor: num(r.actor), at: r.at }));
    },

    /**
     * Name a release for a project. `ownProject` is the
     * slug of the tracker's home project, which the caller knows and the store
     * does not: it is refused (`own-project`), as is a name that is not
     * `release-<n>` (`bad-release`), a project nobody may see
     * (`unknown-project`), and anyone but the project's operator as a person
     * or a loop (`not-allowed`). Whether the tag exists is the caller's to
     * check: the store has no git. In one transaction: the release it runs is
     * read, the new row written and read back. Answers `{ project, from, to,
     * changed }`; `changed` is false, and nothing is written, when it already
     * runs that release.
     */
    nameRelease({ project, release, actor, ownProject }) {
      const to = String(release ?? '').trim();
      if (!isReleaseName(to)) throw new StoreError('bad-release', `"${release}" is not a release name; a release is named release-<n>, n a whole number from 1.`);
      return transaction(() => {
        const p = releaseWriteCheck(this, { project, actor, ownProject });
        return writeRelease(this, p, to, actor);
      });
    },

    /**
     * Roll a project back: name again the release it ran before the
     * one it runs now (lib/releases.mjs rollBackTarget: the newest earlier
     * entry numbered lower). The same refusals as nameRelease, and
     * `nothing-to-roll-back-to` when there is no such release. Answers
     * `{ project, from, to, changed: true }`, read back.
     */
    rollBackRelease({ project, actor, ownProject }) {
      return transaction(() => {
        const p = releaseWriteCheck(this, { project, actor, ownProject });
        const history = this.projectReleases(p.slug);
        const to = rollBackTarget(history);
        if (!to) {
          throw new StoreError('nothing-to-roll-back-to', history.length
            ? `${p.name} runs ${history[0].release}, and no earlier release was ever named for it; there is nothing to roll back to.`
            : `${p.name} has no release named yet; there is nothing to roll back to.`);
        }
        return writeRelease(this, p, to, actor);
      });
    },

    /**
     * Mark every comment on `ticket` so far as seen by `actor` (the
     * bus count in the page's header). The mark is the newest comment's id,
     * read back in the same transaction; a mark never moves backwards.
     * Answers `{ ticket, comment }`.
     */
    markSeen({ actor, ticket }) {
      return transaction(() => {
        requireActor(actor, 'the actor');
        const row = requireTicketRow(ticket);
        const newest = num(db.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM comments WHERE ticket = ?').get(row.id).n);
        db.prepare(`INSERT INTO seen_marks (actor, ticket, comment, at) VALUES (?, ?, ?, ?)
          ON CONFLICT (actor, ticket) DO UPDATE SET comment = MAX(comment, excluded.comment), at = excluded.at`)
          .run(actor, row.id, newest, now());
        const back = db.prepare('SELECT comment FROM seen_marks WHERE actor = ? AND ticket = ?').get(actor, row.id);
        if (!back || num(back.comment) < newest) throw new StoreError('write-failed', `the seen mark on ${row.id} did not read back.`);
        return { ticket: row.id, comment: num(back.comment) };
      });
    },

    /**
     * How many comments on `ticket` `actor` has not seen: those newer than
     * their mark (all of them when they have none), never their own.
     */
    unseenCount({ actor, ticket }) {
      const mark = db.prepare('SELECT comment FROM seen_marks WHERE actor = ? AND ticket = ?').get(actor, String(ticket));
      return num(db.prepare('SELECT COUNT(*) AS n FROM comments WHERE ticket = ? AND id > ? AND author != ?')
        .get(String(ticket), mark ? num(mark.comment) : 0, actor).n);
    },

    /**
     * Every comment that could be a loop's card naming a SQL file, oldest first:
     * `{ id, ticket, ticketName, project, author, body, createdAt }`. A cheap
     * prefilter only; tracker/sqlHandoffs.mjs decides which are cards.
     */
    sqlCardRows() {
      return db.prepare("SELECT c.id, c.ticket, c.author, c.body, c.created_at, t.name AS ticket_name, t.project FROM comments c JOIN tickets t ON t.id = c.ticket WHERE c.body LIKE '%.sql%' AND c.body LIKE '%NEEDED FROM %' ORDER BY c.id").all()
        .map((r) => ({ id: num(r.id), ticket: r.ticket, ticketName: r.ticket_name, project: r.project, author: num(r.author), body: r.body, createdAt: r.created_at }));
    },

    /**
     * The SQL files a person marked on Settings > Database Setup, one
     * project's: `{ path, mark, card, actor, actorName, at }`, newest first.
     * `mark` is `run` or `not-needed`; `card` is the newest card comment that
     * had handed the file over when it was marked.
     */
    sqlMarks(project) {
      return db.prepare('SELECT m.*, a.name AS actor_name FROM sql_marks m LEFT JOIN actors a ON a.id = m.actor WHERE m.project = ? ORDER BY m.at DESC, m.path').all(String(project))
        .map((r) => ({ path: r.path, mark: r.mark, card: num(r.card), actor: num(r.actor), actorName: r.actor_name ?? null, at: r.at }));
    },

    /**
     * Mark SQL files of one project: `files` is `[{ path, card }]`, `mark` is
     * `run` or `not-needed`. One transaction, each row read back; a file
     * already marked is marked again (its mark, card, actor and time replaced).
     * Answers the rows saved.
     */
    setSqlMarks({ project, files, mark, actor }) {
      if (!['run', 'not-needed'].includes(mark)) throw new StoreError('bad-mark', `a SQL mark is "run" or "not-needed", not "${mark}".`);
      if (!this.getProject(project)) throw new StoreError('unknown-project', `no project "${project}".`);
      if (!Array.isArray(files) || !files.length) throw new StoreError('bad-files', 'name at least one SQL file to mark.');
      return transaction(() => {
        const at = now();
        const put = db.prepare('INSERT INTO sql_marks (project, path, mark, card, actor, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(project, path) DO UPDATE SET mark = excluded.mark, card = excluded.card, actor = excluded.actor, at = excluded.at');
        for (const f of files) put.run(project, String(f.path), mark, Number(f.card), actor, at);
        const saved = this.sqlMarks(project);
        for (const f of files) {
          const row = saved.find((m) => m.path === f.path);
          if (!row || row.mark !== mark || row.card !== Number(f.card) || row.actor !== actor) {
            throw new StoreError('write-failed', `the mark on ${f.path} did not read back as written.`);
          }
        }
        return files.map((f) => saved.find((m) => m.path === f.path));
      });
    },

    /** Take one file's mark off, read back. Answers true when there was one. */
    clearSqlMark({ project, path }) {
      const r = db.prepare('DELETE FROM sql_marks WHERE project = ? AND path = ?').run(String(project), String(path));
      if (this.sqlMarks(project).some((m) => m.path === path)) throw new StoreError('write-failed', `the mark on ${path} was still there after it was removed.`);
      return num(r.changes) === 1;
    },

    /** A ticket's comments, oldest first. */
    listComments(ticket) {
      return db.prepare('SELECT * FROM comments WHERE ticket = ? ORDER BY id').all(String(ticket)).map(commentFromRow);
    },

    /**
     * Keep a file on a ticket: `bytes` (a Buffer or Uint8Array, 1 byte to
     * MAX_ATTACHMENT), its `name` and `type`, added by `actor`. The row is
     * read back, bytes and all, in the same transaction; a mismatch writes
     * nothing. Answers the attachment as listed (no bytes).
     */
    addAttachment({ ticket, name, type, bytes, actor }) {
      const { fileName, fileType } = checkedFile({ name, type, bytes }, 'attach');
      return transaction(() => {
        requireActor(actor, 'the actor');
        const row = requireTicketRow(ticket);
        const r = db.prepare('INSERT INTO attachments (ticket, name, type, size, bytes, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(row.id, fileName, fileType, bytes.length, bytes, actor, now());
        const id = num(r.lastInsertRowid);
        const back = db.prepare('SELECT * FROM attachments WHERE id = ?').get(id);
        if (!back || !Buffer.from(back.bytes).equals(Buffer.from(bytes)) || back.name !== fileName) {
          throw new StoreError('write-failed', `${fileName} did not read back from the database.`);
        }
        return attachmentFromRow(back);
      });
    },

    /** A ticket's attachments, oldest first, without their bytes. */
    listAttachments(ticket) {
      return db.prepare('SELECT id, ticket, name, type, size, added_by, created_at FROM attachments WHERE ticket = ? ORDER BY id')
        .all(String(ticket)).map(attachmentFromRow);
    },

    /**
     * Every file on a project's tickets, newest first, without their bytes:
     * each as listed (attachmentFromRow) with its ticket's name and the name
     * of whoever added it (the Docs page's Task Files table).
     */
    listProjectAttachments(project) {
      return db.prepare(`SELECT a.id, a.ticket, a.name, a.type, a.size, a.added_by, a.created_at,
          t.name AS ticket_name, ac.name AS added_by_name
        FROM attachments a JOIN tickets t ON t.id = a.ticket LEFT JOIN actors ac ON ac.id = a.added_by
        WHERE t.project = ? ORDER BY a.created_at DESC, a.id DESC`)
        .all(String(project))
        .map((row) => ({ ...attachmentFromRow(row), ticketName: row.ticket_name, addedByName: row.added_by_name ?? null }));
    },

    /**
     * Change the name of attachment `id` on `ticket` to `name`, by `actor`,
     * under the same name rules as addAttachment. The bytes are untouched.
     * Writes an `attachment` event (from the old name to the new) and reads
     * the row back in the same transaction; a mismatch writes nothing. The
     * same name again changes nothing and writes no event. Answers the
     * attachment as listed with `changed` (true or false).
     */
    renameAttachment({ ticket, id, name, actor }) {
      const fileName = canonicalFileName(name);
      return transaction(() => {
        requireActor(actor, 'the actor');
        const row = requireTicketRow(ticket);
        const was = attachmentRow(row.id, id);
        if (was.name === fileName) return { ...attachmentFromRow(was), changed: false };
        db.prepare('UPDATE attachments SET name = ? WHERE id = ? AND ticket = ?').run(fileName, num(was.id), row.id);
        const back = db.prepare('SELECT id, ticket, name, type, size, added_by, created_at FROM attachments WHERE id = ?').get(num(was.id));
        if (!back || back.name !== fileName) throw new StoreError('write-failed', `${was.name} did not read back as ${fileName}.`);
        writeEvent(row.id, actor, 'attachment', was.name, fileName, now());
        return { ...attachmentFromRow(back), changed: true };
      });
    },

    /**
     * Remove attachment `id` from `ticket`, by `actor`: the row and its
     * bytes go, and an `attachment` event (from its name to null) records
     * who removed it. Checked gone in the same transaction; anything left
     * writes nothing. Answers the attachment as it was listed.
     */
    removeAttachment({ ticket, id, actor }) {
      return transaction(() => {
        requireActor(actor, 'the actor');
        const row = requireTicketRow(ticket);
        const was = attachmentRow(row.id, id);
        db.prepare('DELETE FROM attachments WHERE id = ? AND ticket = ?').run(num(was.id), row.id);
        if (db.prepare('SELECT 1 FROM attachments WHERE id = ?').get(num(was.id))) {
          throw new StoreError('write-failed', `${was.name} is still on ${row.id} after removing it.`);
        }
        writeEvent(row.id, actor, 'attachment', was.name, null, now());
        return attachmentFromRow(was);
      });
    },

    /** One attachment of a ticket with its `bytes` (a Buffer), or null when the ticket has none by that id. */
    getAttachment(ticket, id) {
      const row = db.prepare('SELECT * FROM attachments WHERE ticket = ? AND id = ?').get(String(ticket), Number(id));
      return row ? { ...attachmentFromRow(row), bytes: Buffer.from(row.bytes) } : null;
    },

    /**
     * Keep a context document on a project: `bytes` (1 byte to
     * MAX_ATTACHMENT), its `name` and `type`, added by `actor`. Read back,
     * bytes and all, in the same transaction; a mismatch writes nothing.
     * Answers the document as listed (no bytes), with its adder's name.
     */
    addProjectDoc({ project, name, type, bytes, actor }) {
      const { fileName, fileType } = checkedFile({ name, type, bytes }, 'upload');
      return transaction(() => {
        requireActor(actor, 'the actor');
        const p = this.getProject(project);
        if (!p) throw new StoreError('unknown-project', `no project "${project}".`);
        const r = db.prepare('INSERT INTO project_docs (project, name, type, size, bytes, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(p.slug, fileName, fileType, bytes.length, bytes, actor, now());
        const back = db.prepare('SELECT * FROM project_docs WHERE id = ?').get(num(r.lastInsertRowid));
        if (!back || back.project !== p.slug || !Buffer.from(back.bytes).equals(Buffer.from(bytes)) || back.name !== fileName) {
          throw new StoreError('write-failed', `${fileName} did not read back from the database.`);
        }
        const adder = db.prepare('SELECT name FROM actors WHERE id = ?').get(actor);
        return { ...projectDocFromRow(back), addedByName: adder?.name ?? null };
      });
    },

    /** A project's context documents, newest first, without their bytes, each with its adder's name. */
    listProjectDocs(project) {
      return db.prepare(`SELECT d.id, d.project, d.name, d.type, d.size, d.added_by, d.created_at, ac.name AS added_by_name
        FROM project_docs d LEFT JOIN actors ac ON ac.id = d.added_by
        WHERE d.project = ? ORDER BY d.created_at DESC, d.id DESC`)
        .all(String(project))
        .map((row) => ({ ...projectDocFromRow(row), addedByName: row.added_by_name ?? null }));
    },

    /** One context document of a project with its `bytes` (a Buffer), or null when the project has none by that id. */
    getProjectDoc(project, id) {
      const row = db.prepare('SELECT * FROM project_docs WHERE project = ? AND id = ?').get(String(project), Number(id));
      return row ? { ...projectDocFromRow(row), bytes: Buffer.from(row.bytes) } : null;
    },

    /**
     * Remove one context document from a project, by `actor`. Refused
     * (`unknown-doc`) when the project has none by that id; read back gone
     * in the same transaction, else nothing is removed (`write-failed`).
     * Answers the document as it was listed.
     */
    removeProjectDoc({ project, id, actor }) {
      return transaction(() => {
        requireActor(actor, 'the actor');
        const row = db.prepare('SELECT id, project, name, type, size, added_by, created_at FROM project_docs WHERE project = ? AND id = ?')
          .get(String(project), Number(id));
        if (!row) throw new StoreError('unknown-doc', `project "${project}" has no context document ${id}.`);
        const r = db.prepare('DELETE FROM project_docs WHERE id = ?').run(row.id);
        if (num(r.changes) !== 1 || db.prepare('SELECT 1 FROM project_docs WHERE id = ?').get(row.id)) {
          throw new StoreError('write-failed', `${row.name} was not removed.`);
        }
        return projectDocFromRow(row);
      });
    },

    /**
     * Make a topic on a project: `name` (trimmed, required),
     * `description` (trimmed, may be blank), made by `actor`. Refused
     * (`bad-name`, `bad-description`, `unknown-project`) with nothing written;
     * read back in the same transaction, else nothing is kept
     * (`write-failed`). Answers the topic as listed.
     */
    addTopic({ project, name, description = '', actor }) {
      const cleanName = topicName(name);
      const cleanDescription = topicDescription(description);
      return transaction(() => {
        requireActor(actor, 'the actor');
        const p = this.getProject(project);
        if (!p) throw new StoreError('unknown-project', `no project "${project}".`);
        const r = db.prepare('INSERT INTO topics (project, name, description, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(p.slug, cleanName, cleanDescription, actor, now());
        const back = db.prepare(`SELECT t.*, ac.name AS created_by_name FROM topics t LEFT JOIN actors ac ON ac.id = t.created_by WHERE t.id = ?`)
          .get(num(r.lastInsertRowid));
        if (!back || back.project !== p.slug || back.name !== cleanName || back.description !== cleanDescription) {
          throw new StoreError('write-failed', `the topic ${cleanName} did not read back from the database.`);
        }
        return topicFromRow(back);
      });
    },

    /**
     * Change a topic of `project`: a new `name` and/or
     * `description`, either left out to keep it, with addTopic's limits and
     * refusals. A topic that is not `project`'s, or no topic at all, is
     * refused (`unknown-topic`) and nothing changes. Read back in the same
     * transaction, else nothing is kept (`write-failed`). Answers the topic
     * as listed.
     */
    changeTopic({ project, id, name, description, actor }) {
      const cleanName = name === undefined ? undefined : topicName(name);
      const cleanDescription = description === undefined ? undefined : topicDescription(description);
      return transaction(() => {
        requireActor(actor, 'the actor');
        const row = projectTopicRow(project, id);
        const wanted = { name: cleanName ?? row.name, description: cleanDescription ?? row.description };
        db.prepare('UPDATE topics SET name = ?, description = ? WHERE id = ?').run(wanted.name, wanted.description, row.id);
        const back = topicRowWithCount(row.id);
        if (!back || back.project !== row.project || back.name !== wanted.name || back.description !== wanted.description) {
          throw new StoreError('write-failed', `the topic ${wanted.name} did not read back as saved.`);
        }
        return topicFromRow(back);
      });
    },

    /**
     * Delete a topic of `project`, and take it off every ticket that
     * carries it: each such ticket gets one `topics` event (the ids before
     * and after) and steps its version, as changeTicket does. All in one
     * transaction, so a failure part-way leaves everything as it was. A
     * topic that is not `project`'s is refused (`unknown-topic`). Answers
     * `{ topic, tickets }`: the topic as it was, and the ids of the tickets
     * it came off.
     */
    removeTopic({ project, id, actor }) {
      return transaction(() => {
        requireActor(actor, 'the actor');
        const row = projectTopicRow(project, id);
        const before = topicRowWithCount(row.id);
        const carriers = db.prepare('SELECT ticket FROM ticket_topics WHERE topic = ? ORDER BY ticket').all(row.id).map((r) => r.ticket);
        const at = now();
        for (const ticket of carriers) {
          const topicsBefore = topicIdsOf(ticket);
          const topicsAfter = topicsBefore.filter((t) => t !== row.id);
          const version = num(ticketRow(ticket).version);
          db.prepare('DELETE FROM ticket_topics WHERE ticket = ? AND topic = ?').run(ticket, row.id);
          const r = db.prepare('UPDATE tickets SET updated_at = ?, version = version + 1 WHERE id = ? AND version = ?').run(at, ticket, version);
          if (num(r.changes) !== 1 || JSON.stringify(topicIdsOf(ticket)) !== JSON.stringify(topicsAfter)) {
            throw new StoreError('write-failed', `ticket ${ticket}'s topics did not read back without ${row.name}.`);
          }
          writeEvent(ticket, actor, 'topics', JSON.stringify(topicsBefore), JSON.stringify(topicsAfter), at);
        }
        const r = db.prepare('DELETE FROM topics WHERE id = ?').run(row.id);
        if (num(r.changes) !== 1 || db.prepare('SELECT 1 FROM topics WHERE id = ?').get(row.id)) {
          throw new StoreError('write-failed', `the topic ${row.name} was not removed.`);
        }
        return { topic: topicFromRow(before), tickets: carriers };
      });
    },

    /**
     * Every ticket of `project` that carries a topic, with its
     * topics as `{ id, name }`, alphabetical (case aside): a Map keyed by
     * ticket id. A ticket with none is not in it.
     */
    ticketTopicsOf(project) {
      const rows = db.prepare(`SELECT tt.ticket, tp.id, tp.name FROM ticket_topics tt
        JOIN topics tp ON tp.id = tt.topic JOIN tickets tk ON tk.id = tt.ticket
        WHERE tk.project = ? ORDER BY tp.name COLLATE NOCASE, tp.id`).all(project);
      const byTicket = new Map();
      for (const r of rows) {
        if (!byTicket.has(r.ticket)) byTicket.set(r.ticket, []);
        byTicket.get(r.ticket).push({ id: num(r.id), name: r.name });
      }
      return byTicket;
    },

    /**
     * Record what one action spent (the API Usage report): `{ project, at, action, model,
     * ticket, input, output, cacheWrite, cacheRead, session }` by `actor`
     * (usageFields says what is refused). A session that already has a row
     * for that model on the project is refused (`usage-exists`), so a pass
     * recorded twice is counted once. Read back in the same transaction,
     * else nothing is kept (`write-failed`). Answers the row as listed.
     */
    addUsage({ project, session = null, actor, ...fields }) {
      const clean = usageFields(fields);
      const sessionId = session == null || session === '' ? null : String(session).trim().slice(0, MAX_USAGE_TEXT);
      return transaction(() => {
        requireActor(actor, 'the actor');
        const p = this.getProject(project);
        if (!p) throw new StoreError('unknown-project', `no project "${project}".`);
        if (sessionId && db.prepare('SELECT 1 FROM api_usage WHERE project = ? AND session = ? AND model = ?').get(p.slug, sessionId, clean.model)) {
          throw new StoreError('usage-exists', `session ${sessionId} already has a row for ${clean.model} on ${p.slug}; nothing was saved.`);
        }
        const r = db.prepare(`INSERT INTO api_usage (project, at, action, model, ticket, input, output, cache_write, cache_read, session, account, created_by, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(p.slug, clean.at, clean.action, clean.model, clean.ticket, clean.input, clean.output, clean.cacheWrite, clean.cacheRead, sessionId, clean.account ?? null, actor, now());
        const back = usageRow(num(r.lastInsertRowid));
        if (!back || !usageMatches(back, { project: p.slug, ...clean })) {
          throw new StoreError('write-failed', 'the API usage row did not read back from the database.');
        }
        return back;
      });
    },

    /**
     * Change an API usage row of `project`: any of addUsage's fields, each
     * left out to keep it, with the same refusals. A row that is not
     * `project`'s, or no row at all, is refused (`unknown-usage`) and nothing
     * changes. Read back in the same transaction, else nothing is kept
     * (`write-failed`). Answers the row as listed.
     */
    changeUsage({ project, id, actor, ...fields }) {
      const clean = usageFields(fields, { partial: true });
      return transaction(() => {
        requireActor(actor, 'the actor');
        const row = projectUsageRow(project, id);
        const wanted = { ...row, ...clean };
        db.prepare(`UPDATE api_usage SET at = ?, action = ?, model = ?, ticket = ?, input = ?, output = ?, cache_write = ?, cache_read = ?, account = ? WHERE id = ?`)
          .run(wanted.at, wanted.action, wanted.model, wanted.ticket, wanted.input, wanted.output, wanted.cacheWrite, wanted.cacheRead, wanted.account ?? null, row.id);
        const back = usageRow(row.id);
        if (!back || !usageMatches(back, wanted)) throw new StoreError('write-failed', 'the API usage row did not read back as saved.');
        return back;
      });
    },

    /**
     * Remove an API usage row of `project`, by `actor`. A row that is not
     * `project`'s is refused (`unknown-usage`). Read back gone in the same
     * transaction, else nothing is removed (`write-failed`). Answers the row
     * as it was listed.
     */
    removeUsage({ project, id, actor }) {
      return transaction(() => {
        requireActor(actor, 'the actor');
        const row = projectUsageRow(project, id);
        const r = db.prepare('DELETE FROM api_usage WHERE id = ?').run(row.id);
        if (num(r.changes) !== 1 || usageRow(row.id)) throw new StoreError('write-failed', 'the API usage row was not removed.');
        return row;
      });
    },

    /** A project's API usage rows, newest first, each with its maker's name. */
    listUsage(project) {
      return db.prepare(`SELECT u.*, ac.name AS created_by_name FROM api_usage u LEFT JOIN actors ac ON ac.id = u.created_by
        WHERE u.project = ? ORDER BY u.at DESC, u.id DESC`).all(String(project)).map(usageFromRow);
    },

    /**
     * What the tracker keeps about the loops' AI accounts, by name:
     * `{ name, label, note, signedInAt, usage }`. Doppler is the record of
     * which accounts exist; no token is ever stored here. `usage` is the last
     * reading, `{ windows, at }`, or null.
     */
    listAiAccounts() {
      return db.prepare('SELECT * FROM ai_accounts ORDER BY name').all()
        .map((r) => ({ name: r.name, label: r.label, note: r.note, signedInAt: r.signed_in_at ?? null, usage: r.usage ? JSON.parse(r.usage) : null }));
    },

    /** Keep any of an account's fields, the rest as they were; read back in the same transaction, else nothing is kept. */
    saveAiAccount({ name, ...fields }) {
      return transaction(() => {
        const was = this.listAiAccounts().find((r) => r.name === name) ?? { name, label: '', note: '', signedInAt: null, usage: null };
        const want = { ...was, ...fields };
        want.label = String(want.label).trim().slice(0, 100);
        want.note = String(want.note).trim().slice(0, 500);
        const usage = want.usage ? JSON.stringify(want.usage) : null;
        db.prepare(`INSERT INTO ai_accounts (name, label, note, signed_in_at, usage) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(name) DO UPDATE SET label = excluded.label, note = excluded.note, signed_in_at = excluded.signed_in_at, usage = excluded.usage`)
          .run(name, want.label, want.note, want.signedInAt, usage);
        const back = this.listAiAccounts().find((r) => r.name === name);
        if (!back || JSON.stringify(back) !== JSON.stringify({ name, label: want.label, note: want.note, signedInAt: want.signedInAt, usage: want.usage })) {
          throw new StoreError('write-failed', `account ${name} did not read back as saved.`);
        }
        return back;
      });
    },

    /** Forget what is kept about an account. */
    removeAiAccount(name) {
      db.prepare('DELETE FROM ai_accounts WHERE name = ?').run(name);
    },

    /** Every project's recorded runs since `from`, added up per account (lower case; a row naming none is left out): `[{ account, actions, total }]`. */
    usageTotalsByAccount(from) {
      return db.prepare(`SELECT LOWER(account) AS account, COUNT(*) AS actions, SUM(input + output + cache_write + cache_read) AS total
        FROM api_usage WHERE account IS NOT NULL AND account <> '' AND at >= ? GROUP BY LOWER(account)`).all(String(from))
        .map((r) => ({ account: r.account, actions: num(r.actions), total: num(r.total) }));
    },

    /**
     * Every project's recorded runs since `from` under one account (its case
     * aside), the four token counts added up per model: `[{ model, input,
     * output, cacheWrite, cacheRead }]`. Totals only, never a row.
     */
    usageTokensByModel({ account, from }) {
      return db.prepare(`SELECT model, SUM(input) AS input, SUM(output) AS output, SUM(cache_write) AS cache_write, SUM(cache_read) AS cache_read
        FROM api_usage WHERE LOWER(account) = LOWER(?) AND at >= ? GROUP BY model ORDER BY model`).all(String(account), String(from))
        .map((r) => ({ model: r.model, input: num(r.input), output: num(r.output), cacheWrite: num(r.cache_write), cacheRead: num(r.cache_read) }));
    },

    /** A project's topics, newest first, each with its maker's name and how many tickets carry it. */
    listTopics(project) {
      return db.prepare(`SELECT t.*, ac.name AS created_by_name,
          (SELECT COUNT(*) FROM ticket_topics tt WHERE tt.topic = t.id) AS tickets
        FROM topics t LEFT JOIN actors ac ON ac.id = t.created_by
        WHERE t.project = ? ORDER BY t.created_at DESC, t.id DESC`)
        .all(String(project))
        .map(topicFromRow);
    },

    /**
     * A project's tags: every tag it has saved and every tag on its tickets,
     * each spelling once, in byTagName order, as `{ name, description,
     * createdBy, createdByName, createdAt, count }`. `count` is how many of
     * the project's tickets carry it (a ticket listing it twice counts
     * once); a tag only in use has a blank description and null maker and
     * time. Two saved tags of one spelling (never made by addTag) list once,
     * the older kept.
     */
    listTags(project) {
      const slug = String(project);
      const counts = new Map();
      for (const r of db.prepare('SELECT tags FROM tickets WHERE project = ?').all(slug)) {
        let tags;
        try { tags = JSON.parse(r.tags); } catch { tags = []; }
        const own = new Set((Array.isArray(tags) ? tags : []).filter((t) => typeof t === 'string' && t));
        for (const t of own) counts.set(t, (counts.get(t) ?? 0) + 1);
      }
      const byName = new Map();
      const saved = db.prepare(`SELECT pt.*, ac.name AS created_by_name FROM project_tags pt LEFT JOIN actors ac ON ac.id = pt.created_by
        WHERE pt.project = ? ORDER BY pt.created_at, pt.id`).all(slug);
      for (const row of saved) if (!byName.has(row.name)) byName.set(row.name, tagFromRow(row));
      for (const name of counts.keys()) {
        if (!byName.has(name)) byName.set(name, { name, description: '', createdBy: null, createdByName: null, createdAt: null });
      }
      return [...byName.keys()].sort(byTagName).map((name) => ({ ...byName.get(name), count: counts.get(name) ?? 0 }));
    },

    /**
     * Save a tag on a project before any ticket carries it: `name` (trimmed,
     * required), `description` (trimmed, may be blank), made by `actor`.
     * Refused with nothing written (`bad-name`, `bad-description`,
     * `unknown-project`, `unknown-actor`), and `tag-exists` when listTags
     * already has that name in any case, saved or in use. Read back in the
     * same transaction, else nothing is kept (`write-failed`). Answers the
     * tag as listTags would.
     */
    addTag({ project, name, description = '', actor }) {
      const cleanName = tagName(name);
      const cleanDescription = tagDescription(description);
      return transaction(() => {
        requireActor(actor, 'the actor');
        const p = this.getProject(project);
        if (!p) throw new StoreError('unknown-project', `no project "${project}".`);
        const same = this.listTags(p.slug).find((t) => t.name.toLowerCase() === cleanName.toLowerCase());
        if (same) throw new StoreError('tag-exists', `a tag named ${same.name} already exists in ${p.name}; nothing was saved.`);
        const r = db.prepare('INSERT INTO project_tags (project, name, description, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(p.slug, cleanName, cleanDescription, actor, now());
        const back = db.prepare('SELECT pt.*, ac.name AS created_by_name FROM project_tags pt LEFT JOIN actors ac ON ac.id = pt.created_by WHERE pt.id = ?')
          .get(num(r.lastInsertRowid));
        if (!back || back.project !== p.slug || back.name !== cleanName || back.description !== cleanDescription) {
          throw new StoreError('write-failed', `the tag ${cleanName} did not read back from the database.`);
        }
        return { ...tagFromRow(back), count: 0 };
      });
    },

    /**
     * Change a tag of `project`, found by its exact `name` (as listTags
     * answers it): a new name (`newName`) and/or `description`, either left
     * out to keep it, with addTag's limits. A new name rewrites the tag on
     * every ticket of the project that carries it, each with one `tags`
     * event (the list before and after) and a version step, as changeTicket
     * does; a new description is kept on the saved tag (saving the tag when
     * it was only in use). A new name another of the project's tags already
     * has, in any case, is refused (`tag-exists`): tags are never merged. A
     * name the project does not have is `unknown-tag`. All in one
     * transaction and read back, else nothing is kept (`write-failed`).
     * Answers `{ tag, tickets }`: the tag as listTags now answers it, and the
     * ids of the tickets whose tags changed.
     */
    renameTag({ project, name, newName, description, actor }) {
      const cleanNew = newName === undefined ? undefined : tagName(newName);
      const cleanDescription = description === undefined ? undefined : tagDescription(description);
      return transaction(() => {
        requireActor(actor, 'the actor');
        const { p, tag } = projectTag(this, project, name);
        const target = cleanNew ?? tag.name;
        const clash = this.listTags(p.slug).find((t) => t.name !== tag.name && t.name.toLowerCase() === target.toLowerCase());
        if (clash) throw new StoreError('tag-exists', `a tag named ${clash.name} already exists in ${p.name}; nothing was changed.`);
        const wantedDescription = cleanDescription ?? tag.description;
        const at = now();
        const tickets = target === tag.name ? [] : retagTickets(p.slug, tag.name, target, actor, at);
        const savedRows = db.prepare('SELECT id FROM project_tags WHERE project = ? AND name = ?').all(p.slug, tag.name);
        if (savedRows.length) {
          db.prepare('UPDATE project_tags SET name = ?, description = ? WHERE project = ? AND name = ?').run(target, wantedDescription, p.slug, tag.name);
        } else if (wantedDescription) {
          db.prepare('INSERT INTO project_tags (project, name, description, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
            .run(p.slug, target, wantedDescription, actor, at);
        }
        const listed = this.listTags(p.slug);
        const back = listed.find((t) => t.name === target);
        if (!back || back.description !== wantedDescription || back.count !== tag.count
            || (target !== tag.name && listed.some((t) => t.name === tag.name))) {
          throw new StoreError('write-failed', `the tag ${target} did not read back as saved.`);
        }
        return { tag: back, tickets };
      });
    },

    /**
     * Delete a tag of `project`, found by its exact `name`: it comes off
     * every ticket of the project that carries it (each with one `tags`
     * event and a version step) and off the project's saved list. All in one
     * transaction, so a failure part-way leaves everything as it was. A name
     * the project does not have is `unknown-tag`. Answers `{ tag, tickets }`:
     * the tag as it was listed, and the ids of the tickets it came off.
     */
    removeTag({ project, name, actor }) {
      return transaction(() => {
        requireActor(actor, 'the actor');
        const { p, tag } = projectTag(this, project, name);
        const tickets = retagTickets(p.slug, tag.name, null, actor, now());
        db.prepare('DELETE FROM project_tags WHERE project = ? AND name = ?').run(p.slug, tag.name);
        if (this.listTags(p.slug).some((t) => t.name === tag.name)) {
          throw new StoreError('write-failed', `the tag ${tag.name} was not removed.`);
        }
        return { tag, tickets };
      });
    },

    /** A ticket's history, oldest first. */
    listEvents(ticket) {
      return db.prepare('SELECT * FROM events WHERE ticket = ? ORDER BY id').all(String(ticket)).map(eventFromRow);
    },

    /**
     * The renames a project's operator made, newest first, as
     * `[{ ticket, from, to, at }]`: what a title run and the loops learn his
     * style from. One per ticket: the title that stood before his first
     * rename in his latest unbroken run of renames on it (a rename by a loop
     * or by anyone else ends a run), and his newest title. A pair whose two
     * titles are the same (A to B and back to A) is left out. `only` is a Set
     * of project slugs to keep to, or null for every project.
     */
    titleExamples({ only = null, limit = 20 } = {}) {
      const rows = db.prepare(`SELECT e.ticket, t.project, e.from_value, e.to_value, e.at, (e.actor = p.operator AND a.kind = 'human') AS his
        FROM events e JOIN tickets t ON t.id = e.ticket JOIN projects p ON p.slug = t.project JOIN actors a ON a.id = e.actor
        WHERE e.field = 'name' ORDER BY e.id DESC`).all();
      const runs = new Map();
      for (const r of rows) {
        if (only && !only.has(r.project)) continue;
        const run = runs.get(r.ticket);
        if (run?.closed) continue;
        if (!r.his) { if (run) run.closed = true; continue; }
        if (run) { run.from = r.from_value; continue; }
        runs.set(r.ticket, { ticket: r.ticket, from: r.from_value, to: r.to_value, at: r.at, closed: false });
      }
      const out = [];
      for (const { ticket, from, to, at } of runs.values()) {
        if (out.length >= limit) break;
        if (from !== to) out.push({ ticket, from, to, at });
      }
      return out;
    },

    /**
     * Every move of a project's tickets into `status`, oldest first:
     * `[{ ticket, at }]`. The weekly progress report reads the moves into
     * Live from it (tracker/progressReport.mjs).
     */
    statusMoves(project, status) {
      return db.prepare("SELECT e.ticket, e.at FROM events e JOIN tickets t ON t.id = e.ticket WHERE t.project = ? AND e.field = 'status' AND e.to_value = ? ORDER BY e.id")
        .all(String(project), canonicalStatus(status)).map((r) => ({ ticket: r.ticket, at: r.at }));
    },

    /**
     * Keep a project's weekly progress report for `week` (its Monday,
     * 'YYYY-MM-DD'). Written once: a second one for the same week is
     * refused, never written over. Read back before it answers
     * `{ id, project, week, title, body, createdAt }`.
     */
    saveProgressReport({ project, week, title, body, at = now() }) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(week))) throw new StoreError('bad-field', `a report's week is its Monday, YYYY-MM-DD, not "${week}".`);
      requireText(title, "a report's title");
      requireText(body, "a report's text");
      return transaction(() => {
        if (!this.getProject(project)) throw new StoreError('unknown-project', `no project "${project}".`);
        if (this.progressReportFor(project, week)) throw new StoreError('report-exists', `${project} already has its report for the week of ${week}; it is never written over.`);
        const r = db.prepare('INSERT INTO progress_reports (project, week, title, body, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(String(project), String(week), String(title), String(body), at);
        const back = this.progressReport(project, num(r.lastInsertRowid));
        if (!back || back.week !== week || back.body !== String(body)) {
          throw new StoreError('write-failed', `the progress report for ${project}, week of ${week}, did not read back.`);
        }
        return back;
      });
    },

    /**
     * Keep the Top Five Developments of one of a project's progress reports
     * (tracker/topDevelopments.mjs): `developments` is `[{ headline,
     * paragraph, tickets: [id] }]`, at most five, and `summary` one plain
     * line (what to say when there are none). Written once: a second for the
     * same report is refused with `top-five-exists`, never written over. Read
     * back before it answers `{ report, project, developments, summary,
     * createdAt }`.
     */
    saveTopDevelopments({ project, report, developments, summary, at = now() }) {
      if (!Array.isArray(developments) || developments.length > 5) throw new StoreError('bad-field', 'the Top Five holds at most five developments.');
      requireText(summary, "the Top Five's summary");
      const json = JSON.stringify(developments);
      return transaction(() => {
        if (!this.progressReport(project, report)) throw new StoreError('unknown-report', `${project} has no progress report ${report}.`);
        if (this.topDevelopmentsFor(project, report)) throw new StoreError('top-five-exists', `${project}'s report ${report} already has its Top Five; it is never written over.`);
        db.prepare('INSERT INTO top_developments (report, project, developments, summary, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(Number(report), String(project), json, String(summary), at);
        const back = this.topDevelopmentsFor(project, report);
        if (!back || JSON.stringify(back.developments) !== json || back.summary !== String(summary)) {
          throw new StoreError('write-failed', `the Top Five for ${project}'s report ${report} did not read back.`);
        }
        return back;
      });
    },

    /** The Top Five of one of a project's progress reports, `{ report, project, developments, summary, createdAt }`, or null. */
    topDevelopmentsFor(project, report) {
      const r = db.prepare('SELECT * FROM top_developments WHERE project = ? AND report = ?').get(String(project), Number(report));
      return r ? { report: num(r.report), project: r.project, developments: JSON.parse(r.developments), summary: r.summary, createdAt: r.created_at } : null;
    },

    /**
     * Record that a project's weekly digest for `week` (its Monday,
     * 'YYYY-MM-DD') went out on the bus (tracker/weeklyDigest.mjs). Once per
     * week: a second is refused with `digest-exists`. Read back.
     */
    recordDigestSent({ project, week, at = now() }) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(week))) throw new StoreError('bad-field', `a digest's week is its Monday, YYYY-MM-DD, not "${week}".`);
      return transaction(() => {
        if (!this.getProject(project)) throw new StoreError('unknown-project', `no project "${project}".`);
        if (this.digestSentFor(project, week)) throw new StoreError('digest-exists', `${project}'s digest for the week of ${week} is already recorded.`);
        db.prepare('INSERT INTO weekly_digests (project, week, sent_at) VALUES (?, ?, ?)').run(String(project), String(week), String(at));
        const back = this.digestSentFor(project, week);
        if (!back) throw new StoreError('write-failed', `the digest record for ${project}, week of ${week}, did not read back.`);
        return back;
      });
    },

    /** When a project's digest for `week` went out, `{ project, week, sentAt }`, or null. */
    digestSentFor(project, week) {
      const r = db.prepare('SELECT * FROM weekly_digests WHERE project = ? AND week = ?').get(String(project), String(week));
      return r ? { project: r.project, week: r.week, sentAt: r.sent_at } : null;
    },

    /** A project's progress report for one week, with its text, or null. */
    progressReportFor(project, week) {
      const r = db.prepare('SELECT * FROM progress_reports WHERE project = ? AND week = ?').get(String(project), String(week));
      return r ? progressReportFromRow(r) : null;
    },

    /** One of a project's progress reports by id, with its text, or null. */
    progressReport(project, id) {
      const r = db.prepare('SELECT * FROM progress_reports WHERE project = ? AND id = ?').get(String(project), Number(id));
      return r ? progressReportFromRow(r) : null;
    },

    /** A project's progress reports, newest week first, without their text: `[{ id, week, title, createdAt }]`. */
    progressReports(project) {
      return db.prepare('SELECT id, week, title, created_at FROM progress_reports WHERE project = ? ORDER BY week DESC, id DESC').all(String(project))
        .map((r) => ({ id: num(r.id), week: r.week, title: r.title, createdAt: r.created_at }));
    },

    close() {
      db.close();
    },
  };
}

export { STATUSES, DELETABLE, DELEGATE_ACTIONS };
