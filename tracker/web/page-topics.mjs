/**
 * The Topics page (/topics): a project's topics and tags.
 *
 * Part of Dane's page: app.mjs is the entry the page loads, holds what
 * every page shares (signing in, the API call, the header, routing and the
 * message strip) and imports this file. Moved out of app.mjs unchanged
 * (Spirality SP-352), so a ticket that changes one page no longer edits the
 * same file as a ticket that changes another.
 */
import { escapeHtml, noProjectsLine, matchesSearch, wireList, TOPIC_COLUMNS, TAG_COLUMNS, TOPIC_COLUMNS_ALL, TAG_COLUMNS_ALL, tagKey, topicWords, tagWords, renderTopicRows, renderTagRows, restoreEdits, renderTopics, topicDeleteQuestion, tagDeleteQuestion, tagAddressable } from './render.mjs';
import { keptFilters, keepFilters, api, setTitle, putTrail, main, projectToDraw, savedProject, ALL_PROJECTS, SignedOut, when, redrawAfter, resultSaid, drawSignIn, PROJECT_KEY, PROJECT_NAME_KEY, showProject, showMessage } from './app.mjs';
import { report } from './page-projects.mjs';
import { askFirst } from './page-dialog.mjs';

/** Where each search is kept in the browser, and the search and sort held now (a redraw keeps both). SP-770. */
const TOPICS_SEARCH_KEY = 'tracker-topics-search';
const TAGS_SEARCH_KEY = 'tracker-tags-search';
const topicsList = { text: null, sort: null };
const tagsList = { text: null, sort: null };

/** The kept search words, once per page load, then whatever the page holds. */
const heldText = (state, key) => {
  if (state.text === null) state.text = typeof keptFilters(key).text === 'string' ? keptFilters(key).text : '';
  return state;
};

/** A new row the search would hide clears the search, so it is seen. */
const clearSearchHiding = (state, key, words) => {
  heldText(state, key);
  if (!words || !state.text || matchesSearch(words, state.text)) return;
  state.text = '';
  keepFilters(key, { text: '' });
};

/**
 * The Topics page (SP-243): the topics of the project picked here (or on
 * the Projects page, else the first) and a Create Topic form, beside the
 * project's tags and a Create Tag form (SP-307, SP-309; tags that cannot be
 * read say so in the Tags half and leave Topics working). Picking another
 * project here selects it, as the Tasks page's picker does. A blank name is
 * refused on the page before anything is sent; after a create the list is
 * read again, and the page says it worked only when the new topic or tag is
 * on it. SP-789: with All Projects remembered (from Tasks, say) the page
 * lists every visible project's topics and tags together, each row naming its
 * project (one read, GET /all-projects/topics); the add forms then ask which
 * project, and every row's Edit and Delete go to that row's own project.
 * `done` and `problem` are the line the last create left, and
 * `problemIn` which form it came from.
 */
export async function drawTopics(done = '', problem = '', problemIn = 'topic') {
  const { projects, yourProjectsOnly } = await api('GET', '/projects');
  setTitle('Topics · Tracker');
  putTrail([{ label: 'Topics' }]);
  if (!projects.length) {
    main.innerHTML = `<h1>Topics</h1><p class="quiet">${escapeHtml(noProjectsLine(yourProjectsOnly))}</p>`;
    return;
  }
  const all = savedProject() === ALL_PROJECTS;
  const project = all ? null : projectToDraw(projects);
  if (all) showProject('All Projects');
  const [{ topics }, tags] = all
    ? await api('GET', '/all-projects/topics').then((r) => [r, Array.isArray(r?.tags) ? r.tags : null])
    : await Promise.all([
      api('GET', topicsPathOf(project.slug)),
      api('GET', tagsPathOf(project.slug)).then((r) => (Array.isArray(r?.tags) ? r.tags : null), (err) => { if (err instanceof SignedOut) throw err; return null; }),
    ]);
  main.innerHTML = renderTopics({ projects, project, topics, tags }, { timeOf: when, done, problem, problemIn });
  report(done, problem);
  const say = (text, failed = false) => showMessage({ kind: failed ? 'error' : 'info', text }, { inPlace: true });
  const again = (text, failed, from = 'topic') => redrawAfter(() => drawTopics(failed ? '' : text, failed ? text : '', from), resultSaid(text, failed), { inPlace: true });
  main.querySelector('.project-picker select').addEventListener('change', (e) => {
    const chosen = projects.find((p) => p.slug === e.target.value);
    if (!chosen && e.target.value) return;
    try {
      localStorage.setItem(PROJECT_KEY, chosen ? chosen.slug : ALL_PROJECTS);
      localStorage.setItem(PROJECT_NAME_KEY, chosen ? chosen.name : 'All Projects');
    } catch { /* the page still works; it is only not remembered */ }
    showProject();
    again('', false);
  });
  const form = main.querySelector('form.create-topic');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = form.querySelector('#topic-name').value.trim();
    const description = form.querySelector('#topic-description').value.trim();
    const button = form.querySelector('button');
    const into = all ? projects.find((p) => p.slug === form.querySelector('#topic-project').value) : project;
    if (!into) return say('Not created: pick a project for the topic first.', true);
    const topicsPath = topicsPathOf(into.slug);
    if (!name) return say('Not created: a topic needs a name.', true);
    button.disabled = true;
    say(`Creating ${name}…`);
    let made;
    try {
      made = await api('POST', topicsPath, { name, description });
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn(`You were signed out; ${name} was not created.`);
      button.disabled = false;
      return say(`Not created: ${err.message}`, true);
    }
    const back = await api('GET', topicsPath, undefined, { unrecorded: true }).catch(() => null);
    const listed = back?.topics?.some((t) => t.id === made.id);
    const madeTopic = back?.topics?.find((t) => t.id === made.id);
    clearSearchHiding(topicsList, TOPICS_SEARCH_KEY, madeTopic ? topicWords(madeTopic) : null);
    again(listed ? `Created ${made.name} in ${into.name}.` : `The tracker said ${made.name} was created, but ${back ? 'it is not listed when read back' : 'the list could not be read back'}.`, !listed);
  });
  // SP-309: Add Tag, the same way: refused blank before sending, said to
  // have worked only when the tag reads back on the list with 0 tasks.
  const tagForm = main.querySelector('form.create-tag');
  tagForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = tagForm.querySelector('#tag-name').value.trim();
    const description = tagForm.querySelector('#tag-description').value.trim();
    const button = tagForm.querySelector('button');
    const into = all ? projects.find((p) => p.slug === tagForm.querySelector('#tag-project').value) : project;
    if (!into) return say('Not created: pick a project for the tag first.', true);
    const tagsPath = tagsPathOf(into.slug);
    if (!name) return say('Not created: a tag needs a name.', true);
    button.disabled = true;
    say(`Creating ${name}…`);
    let made;
    try {
      made = await api('POST', tagsPath, { name, description });
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn(`You were signed out; ${name} was not created.`);
      button.disabled = false;
      return say(`Not created: ${err.message}`, true);
    }
    const back = await api('GET', tagsPath, undefined, { unrecorded: true }).catch(() => null);
    const listed = back?.tags?.some((t) => t.name === made.name && t.count === 0);
    const madeTag = back?.tags?.find((t) => t.name === made.name);
    clearSearchHiding(tagsList, TAGS_SEARCH_KEY, madeTag ? tagWords(madeTag) : null);
    again(listed ? `Created the tag ${made.name} in ${into.name}.` : `The tracker said the tag ${made.name} was created, but ${back ? 'it is not listed when read back' : 'the list could not be read back'}.`, !listed, 'tag');
  });
  wireTopicRows(project, topics, say, again);
  if (Array.isArray(tags)) wireTagRows(project, tags, say, again);
}

/** A project's topics and tags addresses. */
const topicsPathOf = (slug) => `/projects/${encodeURIComponent(slug)}/topics`;
const tagsPathOf = (slug) => `/projects/${encodeURIComponent(slug)}/tags`;

/**
 * SP-310: each Tags row's Edit and Delete, as wireTopicRows does for
 * topics. Edit draws the row as Name and Description boxes (a blank name is
 * refused before anything is sent); Cancel puts the row back. Delete asks
 * first, naming how many tasks carry the tag. After either, the list is read
 * again and the page says it worked only when the read-back shows it: the
 * new name and words with the same task count for an edit, the tag gone for
 * a delete. A tag named "." or ".." is refused on the page (tagAddressable).
 * SP-770: the Tags search and sort redraw the body, so each click and submit
 * is heard on the body; a row being edited keeps its unsaved words and stays
 * shown whatever is typed.
 */
function wireTagRows(project, tags, say, again) {
  const table = main.querySelector('table.tag-list');
  if (!table) return;
  const byName = new Map(tags.map((t) => [tagKey(t), t]));
  const editing = new Map();
  // A row's own project: its `project` in All Projects, else the one drawn.
  const tagsPathFor = (tag) => tagsPathOf(tag.project ?? project.slug);
  const projectNameOf = (tag) => tag.projectName ?? project.name;
  const pathOf = (tag) => `${tagsPathFor(tag)}/${encodeURIComponent(tag.name)}`;
  const readBack = (tag) => api('GET', tagsPathFor(tag), undefined, { unrecorded: true }).catch((err) => { if (err instanceof SignedOut) throw err; return null; });
  const unsendable = (tag) => (tagAddressable(tag.name) ? '' : `the tag ${tag.name} cannot be changed here; take it off its tasks on the List view.`);
  const show = wireList({
    table, search: main.querySelector('#tags-search'), count: main.querySelector('.tags-count'),
    columns: project ? TAG_COLUMNS : TAG_COLUMNS_ALL, rows: tags, searchOf: tagWords, nouns: ['tag', 'tags'], state: heldText(tagsList, TAGS_SEARCH_KEY),
    drawBody: (shown) => renderTagRows(shown, { editing, all: tags }),
    afterDraw: (body) => restoreEdits(body, editing, 'form.edit-tag', 'tag'),
    keep: (t) => editing.has(tagKey(t)),
    onChange: (state) => keepFilters(TAGS_SEARCH_KEY, { text: state.text }),
  });
  const body = table.tBodies[0];
  const rowOf = (key) => [...body.rows].find((r) => r.dataset.tag === key);
  body.addEventListener('input', (e) => {
    const form = e.target.closest('form.edit-tag');
    if (form) editing.set(form.dataset.tag, { name: form.querySelector('input[name="name"]').value, description: form.querySelector('textarea[name="description"]').value });
  });
  body.addEventListener('click', async (e) => {
    const edit = e.target.closest('button[data-edit-tag]');
    const cancel = e.target.closest('.cancel-edit');
    const remove = e.target.closest('button[data-delete-tag]');
    if (edit) {
      const tag = byName.get(edit.dataset.editTag);
      if (!tag) return;
      if (unsendable(tag)) return say(`Not changed: ${unsendable(tag)}`, true);
      editing.set(tagKey(tag), { name: tag.name, description: tag.description ?? '' });
      show();
      rowOf(tagKey(tag))?.querySelector('input')?.focus();
    } else if (cancel) {
      const name = cancel.closest('form.edit-tag')?.dataset.tag;
      editing.delete(name);
      show();
      rowOf(name)?.querySelector('button[data-edit-tag]')?.focus();
    } else if (remove) {
      const tag = byName.get(remove.dataset.deleteTag);
      if (!tag) return;
      if (unsendable(tag)) return say(`Not deleted: ${unsendable(tag)}`, true);
      if (!await askFirst({ question: tagDeleteQuestion(tag), button: 'Delete', tone: 'danger' })) return;
      remove.disabled = true;
      say(`Deleting ${tag.name}…`);
      let gone;
      try {
        gone = await api('DELETE', pathOf(tag));
      } catch (err) {
        if (err instanceof SignedOut) return drawSignIn(`You were signed out; ${tag.name} was not deleted.`);
        remove.disabled = false;
        return say(`Not deleted: ${err.message}`, true);
      }
      let back;
      try { back = await readBack(tag); } catch { return drawSignIn(); }
      const stillThere = !back || back.tags?.some((x) => x.name === tag.name);
      const n = gone?.tickets?.length ?? 0;
      again(stillThere
        ? `The tracker said the tag ${tag.name} was deleted, but ${back ? 'it is still listed when read back' : 'the list could not be read back'}.`
        : `Deleted the tag ${tag.name} from ${projectNameOf(tag)}${n ? ` and from the ${n === 1 ? '1 task' : `${n} tasks`} that carried it` : ''}.`, stillThere, 'tag');
    }
  });
  body.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target.closest('form.edit-tag');
    const tag = byName.get(form?.dataset.tag);
    if (!tag) return;
    const name = form.querySelector('input[name="name"]').value.trim();
    const description = form.querySelector('textarea[name="description"]').value.trim();
    if (!name) return say('Not saved: a tag needs a name.', true);
    for (const control of form.querySelectorAll('button')) control.disabled = true;
    say(`Saving ${name}…`);
    let changed;
    try {
      changed = await api('PATCH', pathOf(tag), { name, description });
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn(`You were signed out; ${tag.name} was not saved.`);
      for (const control of form.querySelectorAll('button')) control.disabled = false;
      return say(`Not saved: ${err.message}`, true);
    }
    let back;
    try { back = await readBack(tag); } catch { return drawSignIn(); }
    const listed = back?.tags?.find((x) => x.name === name);
    const oldGone = name === tag.name || !back?.tags?.some((x) => x.name === tag.name);
    const ok = Boolean(listed && oldGone && listed.description === description && listed.count === tag.count);
    const n = changed?.tickets?.length ?? 0;
    const moved = name === tag.name ? '' : ` (was ${tag.name}${n ? `, on ${n === 1 ? '1 task' : `${n} tasks`}` : ''})`;
    again(ok
      ? `Saved the tag ${name}${moved}.`
      : `The tracker said the tag ${name} was saved, but ${back ? 'the list does not show it that way when read back' : 'the list could not be read back'}.`, !ok, 'tag');
  });
}

/**
 * SP-308: each Topics row's Edit and Delete. Edit draws the row as Name and
 * Description boxes (a blank name is refused before anything is sent);
 * Cancel puts the row back. Delete asks first, naming how many tasks
 * carry the topic. After either, the list is read again and the page says
 * it worked only when the read-back shows it: the new words for an edit,
 * the topic gone for a delete. SP-770: the Topics search and sort redraw the
 * body, so each click and submit is heard on the body; a row being edited
 * keeps its unsaved words and stays shown whatever is typed.
 */
function wireTopicRows(project, topics, say, again) {
  const table = main.querySelector('table.topic-list');
  if (!table) return;
  const byId = new Map(topics.map((t) => [String(t.id), t]));
  const editing = new Map();
  const topicsPathFor = (topic) => topicsPathOf(topic.project ?? project.slug);
  const readBack = (topic) => api('GET', topicsPathFor(topic), undefined, { unrecorded: true }).catch((err) => { if (err instanceof SignedOut) throw err; return null; });
  const show = wireList({
    table, search: main.querySelector('#topics-search'), count: main.querySelector('.topics-count'),
    columns: project ? TOPIC_COLUMNS : TOPIC_COLUMNS_ALL, rows: topics, searchOf: topicWords, nouns: ['topic', 'topics'], state: heldText(topicsList, TOPICS_SEARCH_KEY),
    drawBody: (shown) => renderTopicRows(shown, { timeOf: when, editing }),
    afterDraw: (body) => restoreEdits(body, editing, 'form.edit-topic', 'topic'),
    keep: (t) => editing.has(String(t.id)),
    onChange: (state) => keepFilters(TOPICS_SEARCH_KEY, { text: state.text }),
  });
  const body = table.tBodies[0];
  const rowOf = (id) => [...body.rows].find((r) => r.dataset.topic === String(id));
  body.addEventListener('input', (e) => {
    const form = e.target.closest('form.edit-topic');
    if (form) editing.set(form.dataset.topic, { name: form.querySelector('input[name="name"]').value, description: form.querySelector('textarea[name="description"]').value });
  });
  body.addEventListener('click', async (e) => {
    const edit = e.target.closest('button[data-edit-topic]');
    const cancel = e.target.closest('.cancel-edit');
    const remove = e.target.closest('button[data-delete-topic]');
    if (edit) {
      const topic = byId.get(edit.dataset.editTopic);
      if (!topic) return;
      editing.set(String(topic.id), { name: topic.name, description: topic.description ?? '' });
      show();
      rowOf(topic.id)?.querySelector('input')?.focus();
    } else if (cancel) {
      const id = cancel.closest('form.edit-topic')?.dataset.topic;
      editing.delete(id);
      show();
      rowOf(id)?.querySelector('button[data-edit-topic]')?.focus();
    } else if (remove) {
      const topic = byId.get(remove.dataset.deleteTopic);
      if (!topic || !await askFirst({ question: topicDeleteQuestion(topic), button: 'Delete', tone: 'danger' })) return;
      remove.disabled = true;
      say(`Deleting ${topic.name}…`);
      let gone;
      try {
        gone = await api('DELETE', `${topicsPathFor(topic)}/${encodeURIComponent(topic.id)}`);
      } catch (err) {
        if (err instanceof SignedOut) return drawSignIn(`You were signed out; ${topic.name} was not deleted.`);
        remove.disabled = false;
        return say(`Not deleted: ${err.message}`, true);
      }
      let back;
      try { back = await readBack(topic); } catch { return drawSignIn(); }
      const stillThere = !back || back.topics?.some((x) => x.id === topic.id);
      const n = gone?.tickets?.length ?? 0;
      again(stillThere
        ? `The tracker said ${topic.name} was deleted, but ${back ? 'it is still listed when read back' : 'the list could not be read back'}.`
        : `Deleted ${topic.name} from ${topic.projectName ?? project.name}${n ? ` and from the ${n === 1 ? '1 task' : `${n} tasks`} that carried it` : ''}.`, stillThere);
    }
  });
  body.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target.closest('form.edit-topic');
    const topic = byId.get(form?.dataset.topic);
    if (!topic) return;
    const name = form.querySelector('input[name="name"]').value.trim();
    const description = form.querySelector('textarea[name="description"]').value.trim();
    if (!name) return say('Not saved: a topic needs a name.', true);
    for (const control of form.querySelectorAll('button')) control.disabled = true;
    say(`Saving ${name}…`);
    try {
      await api('PATCH', `${topicsPathFor(topic)}/${encodeURIComponent(topic.id)}`, { name, description });
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn(`You were signed out; ${topic.name} was not saved.`);
      for (const control of form.querySelectorAll('button')) control.disabled = false;
      return say(`Not saved: ${err.message}`, true);
    }
    let back;
    try { back = await readBack(topic); } catch { return drawSignIn(); }
    const listed = back?.topics?.find((x) => x.id === topic.id);
    const ok = listed && listed.name === name && listed.description === description;
    again(ok ? `Saved ${name}.` : `The tracker said ${name} was saved, but ${back ? 'the list does not show the new words when read back' : 'the list could not be read back'}.`, !ok);
  });
}
