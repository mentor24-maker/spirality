/**
 * The Topics page (page-topics.mjs): its topic and tag rows.
 *
 * Split out of render.mjs (SP-364), which re-exports it, so every importer
 * still names render.mjs. Its rule holds here too: every character of
 * ticket text is escaped before it is drawn.
 */
import { escapeHtml, renderListHeadings, renderListSearch, listCountLine } from './render-common.mjs';
import { renderProjectPicker } from './render-tasks.mjs';

/**
 * SP-308: a Topics row being edited, drawn in place of the row: Name and
 * Description boxes holding the topic's words, then Save and Cancel. The
 * row keeps its `data-topic`, so the page finds it again. Every word escaped.
 */
export function renderTopicEditRow(t) {
  const id = escapeHtml(t.id);
  return `<td colspan="${t.projectName ? 6 : 5}" class="edit-topic-cell"><form class="edit-topic fields" data-topic="${id}">
      <label for="topic-name-${id}">Name</label>
      <input id="topic-name-${id}" name="name" maxlength="200" autocomplete="off" value="${escapeHtml(t.name)}">
      <label for="topic-description-${id}">Description</label>
      <textarea id="topic-description-${id}" name="description" rows="3" maxlength="5000">${escapeHtml(t.description ?? '')}</textarea>
      <div class="row"><button type="submit" class="btn btn-save btn-sm">Save</button><button type="button" class="btn btn-sm cancel-edit">Cancel</button></div>
    </form></td>`;
}

/** SP-308: the question asked before a topic is deleted, naming how many tasks carry it. */
export function topicDeleteQuestion(t) {
  const n = Number.isInteger(t?.tickets) && t.tickets > 0 ? t.tickets : 0;
  const carried = n === 0 ? 'No task carries it.' : `It comes off the ${n === 1 ? '1 task' : `${n} tasks`} that ${n === 1 ? 'carries' : 'carry'} it.`;
  return `Delete the topic ${t?.name ?? ''}${t?.projectName ? ` from ${t.projectName}` : ''}? ${carried}`;
}

/**
 * SP-310: a Tags row being edited, drawn in place of the row: Name and
 * Description boxes holding the tag's words, then Save and Cancel. The row
 * keeps its `data-tag`, so the page finds it again. Every word escaped; the
 * boxes' ids are numbered by `index` (a tag's name may hold any character).
 */
export function renderTagEditRow(t, index = 0) {
  const n = Number.isInteger(index) && index >= 0 ? index : 0;
  return `<td colspan="${t.projectName ? 5 : 4}" class="edit-tag-cell"><form class="edit-tag fields" data-tag="${escapeHtml(tagKey(t))}">
      <label for="tag-name-${n}">Name</label>
      <input id="tag-name-${n}" name="name" maxlength="100" autocomplete="off" value="${escapeHtml(t.name)}">
      <label for="tag-description-${n}">Description</label>
      <textarea id="tag-description-${n}" name="description" rows="3" maxlength="5000">${escapeHtml(t.description ?? '')}</textarea>
      <div class="row"><button type="submit" class="btn btn-save btn-sm">Save</button><button type="button" class="btn btn-sm cancel-edit">Cancel</button></div>
    </form></td>`;
}

/** SP-310: the question asked before a tag is deleted, naming how many tasks carry it. */
export function tagDeleteQuestion(t) {
  const n = Number.isInteger(t?.count) && t.count > 0 ? t.count : 0;
  const carried = n === 0 ? 'No task carries it.' : `It comes off the ${n === 1 ? '1 task' : `${n} tasks`} that ${n === 1 ? 'carries' : 'carry'} it.`;
  return `Delete the tag ${t?.name ?? ''}${t?.projectName ? ` from ${t.projectName}` : ''}? ${carried}`;
}

/**
 * Whether a tag's name can be sent in an address: "." and ".." are folded
 * away by the browser (a request for one would reach another address), so
 * the page refuses to change or delete them by address.
 */
export function tagAddressable(name) {
  return typeof name === 'string' && name !== '' && name !== '.' && name !== '..';
}

/**
 * What names a tag's row on the page. Tags belong to a project, so in All
 * Projects (a row carrying its `projectName`) the same name in two projects is
 * two rows, told apart by the project's slug; with one project it is the name.
 */
export const tagKey = (t) => (t.projectName ? `${t.project}\n${t.name}` : t.name);

/** The Project heading All Projects adds, sortable by the project's name. */
const PROJECT_COLUMN = Object.freeze({ key: 'project', label: 'Project', type: 'text', value: (t) => t.projectName });

/** The Topics table's headings (SP-770): Name, Created By and Created sort; Description and the buttons are plain. */
export const TOPIC_COLUMNS = Object.freeze([
  { key: 'name', label: 'Name', type: 'text', value: (t) => t.name },
  { key: 'about', label: 'Description' },
  { key: 'by', label: 'Created By', type: 'text', value: (t) => t.createdByName },
  { key: 'when', label: 'Created', type: 'time', value: (t) => t.createdAt },
  { key: 'actions', label: '', html: '' },
]);

/** The Topics table's headings in All Projects: Project after Name. */
export const TOPIC_COLUMNS_ALL = Object.freeze([TOPIC_COLUMNS[0], PROJECT_COLUMN, ...TOPIC_COLUMNS.slice(1)]);

/** The Tags table's headings (SP-770): Tag and Tasks sort. */
export const TAG_COLUMNS = Object.freeze([
  { key: 'name', label: 'Tag', type: 'text', value: (t) => t.name },
  { key: 'about', label: 'Description' },
  { key: 'count', label: 'Tasks', type: 'number', value: (t) => t.count },
  { key: 'actions', label: '', html: '' },
]);

/** The Tags table's headings in All Projects: Project after Tag. */
export const TAG_COLUMNS_ALL = Object.freeze([TAG_COLUMNS[0], PROJECT_COLUMN, ...TAG_COLUMNS.slice(1)]);

/** The words a Topics search looks in: name, description, who made it and (All Projects) the project. */
export const topicWords = (t) => [t.name, t.description, t.createdByName, t.projectName];

/** The words a Tags search looks in: name, description and (All Projects) the project. */
export const tagWords = (t) => [t.name, t.description, t.projectName];

const projectCell = (t) => (t.projectName ? `\n      <td class="project">${escapeHtml(t.projectName ?? t.project)}</td>` : '');

const topicRow = (t, timeOf) => `<tr data-topic="${escapeHtml(t.id)}">
      <td class="name">${escapeHtml(t.name)}</td>${projectCell(t)}
      <td class="about">${t.description ? escapeHtml(t.description) : '<span class="quiet">none</span>'}</td>
      <td class="by">${t.createdByName ? escapeHtml(t.createdByName) : '<span class="quiet">unknown</span>'}</td>
      <td class="when">${escapeHtml(timeOf(t.createdAt))}</td>
      <td class="actions"><button type="button" class="btn btn-sm edit-topic" data-edit-topic="${escapeHtml(t.id)}" aria-label="Edit ${escapeHtml(t.name)}">Edit</button>
        <button type="button" class="btn btn-danger btn-sm delete-topic" data-delete-topic="${escapeHtml(t.id)}" aria-label="Delete ${escapeHtml(t.name)}">Delete</button></td></tr>`;

const tagRow = (t) => `<tr data-tag="${escapeHtml(tagKey(t))}">
      <td class="name"><span class="tag">${escapeHtml(t.name)}</span></td>${projectCell(t)}
      <td class="about">${t.description ? escapeHtml(t.description) : '<span class="quiet">none</span>'}</td>
      <td class="count">${t.count} ${t.count === 1 ? 'task' : 'tasks'}</td>
      <td class="actions"><button type="button" class="btn btn-sm edit-tag" data-edit-tag="${escapeHtml(tagKey(t))}" aria-label="Edit ${escapeHtml(t.name)}">Edit</button>
        <button type="button" class="btn btn-danger btn-sm delete-tag" data-delete-tag="${escapeHtml(tagKey(t))}" aria-label="Delete ${escapeHtml(t.name)}">Delete</button></td></tr>`;

/**
 * The Topics table's rows (SP-770). A topic whose id is in `editing` (a Map
 * of id to the Name and Description typed so far) is drawn as its edit row
 * as its edit row. The boxes are drawn with the SAVED words (the page puts
 * the typed ones in after each draw, `restoreEdits`), so `data-topic` and the
 * boxes' default values stay what is saved, and the page's own refresh still
 * sees unsaved words as unsaved.
 */
export function renderTopicRows(topics, { timeOf, editing = new Map() }) {
  return topics.map((t) => (editing.has(String(t.id))
    ? `<tr data-topic="${escapeHtml(t.id)}">${renderTopicEditRow(t)}</tr>`
    : topicRow(t, timeOf))).join('');
}

/**
 * The Tags table's rows (SP-770), the same way. `all` is every tag in the
 * order read, so a row's edit boxes keep the number they had before a sort.
 */
export function renderTagRows(tags, { editing = new Map(), all = tags } = {}) {
  return tags.map((t) => (editing.has(tagKey(t))
    ? `<tr data-tag="${escapeHtml(tagKey(t))}">${renderTagEditRow(t, all.indexOf(t))}</tr>`
    : tagRow(t))).join('');
}

/**
 * The Topics page (SP-243), in two equal halves (SP-307): Topics on the
 * left, Tags on the right; a narrow screen stacks them, Topics first
 * (app.css). Each half opens with its add form folded shut (a "colex", a
 * <details>): Add Topic, and Add Tag (SP-309). Then the Topics half lists
 * the picked project's topics, newest first, each with its description,
 * maker and time, and the Tags half every tag the project has saved or
 * uses, alphabetically, each with its description and how many tasks carry
 * it (`tags`, from GET /projects/<slug>/tags; null when they could not be
 * read). `done` and `problem` are the line the last create left; when
 * `problem` is set, the form it came from (`problemIn`, 'topic' or 'tag')
 * is drawn open, so a refused create is not hidden away. `timeOf` puts a
 * time in words. Every name, description and tag is escaped.
 */
export function renderTopics({ projects, project, topics = [], tags = [] }, { timeOf, done = '', problem = '', problemIn = 'topic' } = {}) {
  // SP-789: no `project` is All Projects: every row names its project, and each add form asks which.
  const all = !project;
  const projectPick = (id) => (all
    ? `<label for="${id}">Project</label>
            <select id="${id}" name="project"><option value="">Pick a Project</option>${projects.map((p) => `<option value="${escapeHtml(p.slug)}">${escapeHtml(p.name)}</option>`).join('')}</select>`
    : '');
  const tagList = tags === null
    ? '<p class="error no-tags">The tags could not be read. Reload the page to try again.</p>'
    : tags.length
      ? `${renderListSearch('tags-search')}
        <div class="table-wrap"><table class="projects tag-list"><thead>${renderListHeadings(all ? TAG_COLUMNS_ALL : TAG_COLUMNS, null)}</thead>
        <tbody>${renderTagRows(tags)}</tbody></table></div>
        <p class="quiet list-count tags-count">${listCountLine(tags.length, tags.length, ['tag', 'tags'])}</p>`
      : '<p class="quiet no-tags">No tags yet: the labels on a project’s tasks are listed here once one is created or used.</p>';
  return `<div class="title-row"><h1>Topics</h1>
    <div class="toolbar">${renderProjectPicker(projects, project?.slug ?? null, { all: true })}</div></div>
    <p class="page-desc">${all
    ? 'The key aspects of every project: their features, mostly. Each topic belongs to one project. Tags are the labels on their tasks.'
    : `The key aspects of ${escapeHtml(project.name)}: its features, mostly. Each topic belongs to one project. Tags are the labels on its tasks.`}</p>
    <div class="topics-columns">
      <section class="topics-half" aria-labelledby="topics-title">
        <details class="colex add-topic"${problem && problemIn !== 'tag' ? ' open' : ''}>
          <summary><span class="fold" aria-hidden="true"></span>Add Topic</summary>
          <form class="create-topic fields">
            ${projectPick('topic-project')}
            <label for="topic-name">Name</label>
            <input id="topic-name" name="name" maxlength="200" autocomplete="off">
            <label for="topic-description">Description</label>
            <textarea id="topic-description" name="description" rows="3" maxlength="5000"></textarea>
            <div class="row"><button type="submit" class="btn btn-primary">Create Topic</button></div>
          </form>
        </details>
        <h2 id="topics-title">Topics</h2>
        ${topics.length
    ? `${renderListSearch('topics-search')}
        <div class="table-wrap"><table class="projects topic-list"><thead>${renderListHeadings(all ? TOPIC_COLUMNS_ALL : TOPIC_COLUMNS, null)}</thead>
        <tbody>${renderTopicRows(topics, { timeOf })}</tbody></table></div>
        <p class="quiet list-count topics-count">${listCountLine(topics.length, topics.length, ['topic', 'topics'])}</p>`
    : `<p class="quiet no-topics">No topics yet: the key features of ${all ? 'each project' : 'this project'} are listed here once one is created.</p>`}
      </section>
      <section class="tags-half" aria-labelledby="tags-title">
        <details class="colex add-tag"${problem && problemIn === 'tag' ? ' open' : ''}>
          <summary><span class="fold" aria-hidden="true"></span>Add Tag</summary>
          <form class="create-tag fields">
            ${projectPick('tag-project')}
            <label for="tag-name">Name</label>
            <input id="tag-name" name="name" maxlength="100" autocomplete="off">
            <label for="tag-description">Description</label>
            <textarea id="tag-description" name="description" rows="3" maxlength="5000"></textarea>
            <div class="row"><button type="submit" class="btn btn-primary">Create Tag</button></div>
          </form>
        </details>
        <h2 id="tags-title">Tags</h2>
        ${tagList}
      </section>
    </div>`;
}

/**
 * Put the words typed so far into the edit rows of a redrawn body (SP-770).
 * `editing` maps a row's key (a topic's id or a tag's saved name) to the
 * `{ name, description }` typed; `attr` is the data attribute holding the key.
 * Set through `.value`, so each box keeps the saved words as its default.
 */
export function restoreEdits(body, editing, form, attr) {
  for (const f of body.querySelectorAll(form)) {
    const typed = editing.get(f.dataset[attr]);
    if (!typed) continue;
    f.querySelector('input[name="name"]').value = typed.name;
    f.querySelector('textarea[name="description"]').value = typed.description;
  }
}
