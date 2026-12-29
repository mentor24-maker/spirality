/**
 * The Tasks page's Add Task box: filing a request, its suggested titles, the filed pod, and the Suggest Next Tasks switch and list.
 *
 * Part of Dane's page: app.mjs is the entry the page loads, holds what
 * every page shares (signing in, the API call, the header, routing and the
 * message strip) and imports this file. Moved out of app.mjs unchanged
 * (Spirality SP-352), so a ticket that changes one page no longer edits the
 * same file as a ticket that changes another.
 */
import { boardTasks, closestToLaunching, renderClosest, renderRelated, NEAREST_LINE, INFO_ICON, renderSuggestMap, mapTicket, suggestGuidancePlaceholder, escapeHtml, renderTitleChoices, titleModeOf, SUGGEST_POLL_MS, moveSuggestion, suggestState, filingPlan, orderPlan, ownRows, checklistTicket, andList, suggestRunLine, suggestGuidanceOver, suggestGuidedLine, renderSuggestRows, renderSuggestionInfo, renderSuggestShapeOptions, renderSuggestTypeOptions, setBoxPick, clearBoxPick, boxPickFor } from './render.mjs';
import { main, drawWaiting, DRAFT_KEY, TITLE_MODE_KEY, SUGGEST_SWITCH_KEY, SUGGEST_SHAPE_KEY, showMessage, clearMessageIf, api, SignedOut, drawSignIn, Refused, MAX_FILE, uploadFile, drawAgain, SUGGEST_STATE_KEY, SUGGEST_TYPE_KEY, SUGGEST_GUIDANCE_KEY, SUGGEST_LEAVE_KEY, PROJECT_KEY } from './app.mjs';
import { drawProject } from './page-tasks.mjs';
import { PRIORITY_ORDER } from './render-tasks.mjs';
import { drawConsole } from './page-console.mjs';

/** The green button that opens the Add Task box: on the trail's row in the standard Tasks header (app.mjs tasksHeader, SP-732). */
export const ADD_TASK_BUTTON = '<button type="button" class="btn btn-save add-task-open" aria-expanded="false" aria-controls="add-task-pane">Add Task</button>';

/**
 * The Add Task box and the two dialogs it uses (SP-669): drawn by List,
 * Lanes, the Console and Waiting on You (SP-693) from here, so the views hold one box in one place,
 * above the filter bar, shut until ADD_TASK_BUTTON opens it (SP-722). `project` is the slug shown, or null for All Projects
 * (SP-402: a Project picker of its own at the top, one for the form and for
 * Suggest Next Tasks alike; SP-723). Wire it with
 * wireAddTask and wireSuggestSide.
 */
export function renderAddTask({ projects, project, projectName }) {
  // Which side of the Add Task box shows: its Suggest button, the side kept in this browser (SP-303).
  const suggesting = savedSuggestSwitch();
  // The project Suggest Next Tasks reads: the one shown, or in All Projects the one picked in the box, if any (SP-723).
  // Choosing Pick a Project in the box on a project's page is not kept: the redraw starts again on the page's project (SP-748).
  const picked = projects.find((p) => p.slug === boxPickFor(project))?.slug ?? null;
  const suggestFor = picked ?? project;
  return `
    <section class="add-task" id="add-task-pane" aria-labelledby="add-task-title" hidden>
      <div class="task-columns">
      <div class="task-main">
      <div class="pane-title"><h2 id="add-task-title">Add Task(s)</h2><button type="button" class="close pane-close" aria-label="Close" title="Close">×</button></div>
      <div class="pane-head">
      <div class="pane-project fields"><div class="beside"><label for="add-project">Project</label>
      <select id="add-project"><option value=""${suggestFor == null ? ' selected' : ''}>Pick a Project</option>${projects.map((p) => `<option value="${escapeHtml(p.slug)}"${p.slug === suggestFor ? ' selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}</select></div></div>
      <div class="pane-priority fields"><div class="beside"><label for="add-priority">Priority</label>
      <select id="add-priority"><option value="">None</option>${PRIORITY_ORDER.map((p) => `<option value="${p}">${p[0].toUpperCase()}${p.slice(1)}</option>`).join('')}</select></div></div>
      </div>
      <div class="pane-switch">
        <div class="title-mode" role="radiogroup" aria-label="How the Title Is Chosen">
          <label><input type="radio" name="title-mode" value="suggest"> Suggest a Title</label>
          <label><input type="radio" name="title-mode" value="own"> Write My Own Title</label>
        </div>
        <button type="button" class="btn btn-save suggest-switch" aria-pressed="${suggesting}">${suggestSwitchWord(suggesting)}</button>
      </div>
      <form class="request fields"${suggesting ? ' hidden' : ''}>
        <div class="own-title">
          <label for="title">Title</label>
          <input id="title" type="text" class="field-long">
        </div>
        <label for="description">Description</label>
        <textarea id="description"></textarea>
        <div class="beside"><div class="label-info"><label for="files">Files</label><button type="button" class="section-info files-info-open" aria-haspopup="dialog" aria-label="About Files" title="About Files">${INFO_ICON}</button></div>
        <input id="files" type="file" multiple aria-describedby="files-info-text"></div>
        <fieldset class="title-choices" hidden>
          <legend>Pick a Title</legend>
          <div class="choices"></div>
        </fieldset>
        <div class="row"><button type="submit" class="btn btn-save submit-task">Suggest Titles</button><button type="button" class="btn btn-save suggest-again" hidden>Suggest Again</button></div>
      </form>
      <div class="suggest-side"${suggesting ? '' : ' hidden'}>
        <div class="suggest-part">${suggestFor == null ? '' : renderSuggestPart(suggestFor)}</div>
      </div>
      </div>
      <section class="closest" aria-labelledby="closest-title"><h2 id="closest-title">Related Tasks</h2><div class="closest-list" aria-live="polite"></div></section>
      </div>
      <div class="pane-foot"><button type="button" class="btn btn-save pane-close">Close</button></div>
    </section>
    <dialog class="kpi-details section-info-dialog files-info" aria-labelledby="files-info-title"><button type="button" class="close" aria-label="Close">×</button><h2 id="files-info-title">Files</h2><div class="kpi-details-body"><p id="files-info-text">Screenshots, PDFs or notes, up to 10 MB each. Files are not kept in the saved draft: after a reload, pick them again.</p></div><div class="row"><button type="button" class="btn">Close</button></div></dialog>
    <dialog class="suggestion-info" aria-labelledby="suggestion-info-title">
      <form method="dialog">
        <button type="submit" class="close" aria-label="Close">×</button>
        <div class="suggestion-info-body"></div>
        <div class="row"><button type="submit" class="btn">Close</button></div>
      </form>
    </dialog>
    <dialog class="project-check" aria-labelledby="project-check-question">
      <form method="dialog">
        <button type="submit" class="close" value="" aria-label="Close: file nothing">×</button>
        <p id="project-check-question">Did you mean for that to be associated with project <strong class="project-name"></strong>?</p>
        <div class="row">
          <button type="submit" class="btn btn-primary" value="move">File in</button>
          <button type="submit" class="btn" value="keep">Keep in ${escapeHtml(projectName)}</button>
        </div>
      </form>
    </dialog>`;
}

/** The Suggest Next Tasks part for one project, with what is kept for it; wireSuggestNext makes it work. */
function renderSuggestPart(project) {
  return `<div class="suggest-next">
        <p class="hint quiet">Reads the project (its plans, documents and code), its Context Documents and its open tickets, and suggests what to do next. Put them in order, untick any you do not want, and file the rest as requests.</p>
        <label class="suggest-guidance">Guidance <textarea rows="3" placeholder="${suggestGuidancePlaceholder(savedSuggestShape(project))}">${escapeHtml(savedSuggestGuidance(project))}</textarea><span class="guidance-over" role="status"></span></label>
        <div class="row run-row"><label class="suggest-shape">Answer <select>${renderSuggestShapeOptions(savedSuggestShape(project))}</select></label><label class="suggest-type">Type <select${savedSuggestShape(project) === 'map' ? ' disabled' : ''}>${renderSuggestTypeOptions(savedSuggestType(project))}</select></label><label class="suggest-leave-out"><input type="checkbox" value="leave-out"${savedSuggestLeaveOut(project) ? ' checked' : ''}${savedSuggestShape(project) === 'map' ? ' disabled' : ''}> Leave Out My Own Steps</label><button type="button" class="btn btn-primary suggest-run">Suggest Next Tasks</button><span class="run-note note" role="status"></span></div>
        <p class="guided-by quiet" hidden></p>
        <ol class="suggestions"></ol>
        <div class="suggest-map" hidden></div>
        <div class="row map-row" hidden><button type="button" class="btn btn-primary file-map">File as One Ticket</button><span class="map-filed"></span></div>
        <div class="row file-row" hidden><button type="button" class="btn btn-primary file-order">File in This Order</button><button type="button" class="btn file-mine" hidden>File My Steps as One Checklist</button></div>
      </div>`;
}

/**
 * Open the Add Task box, or shut it (SP-722): the green button's click, the
 * old New request address, and a redraw putting it back as he had it. The
 * button says which it is; the box hears `pane-open` when it opens.
 */
export function openAddTask(open = true) {
  const box = main.querySelector('section.add-task');
  if (!box) return;
  const was = !box.hidden;
  box.hidden = !open;
  main.querySelector('.add-task-open').setAttribute('aria-expanded', String(open));
  if (open && !was) box.dispatchEvent(new Event('pane-open'));
}

/**
 * Draw the view the Add Task box sits on again: the Console, or List / Lanes
 * for `slug` (SP-669). Filing and the Suggest side's own redraws use it so the
 * page stays where it was. A page that is about more than a project (one
 * ticket, a search; SP-733) gives its own redraw as `view`, a function taking `opts`.
 */
function drawView(slug, view, opts) {
  if (typeof view === 'function') return view(opts);
  if (view === 'waiting') return drawWaiting(opts);
  return view === 'console' ? drawConsole(opts) : drawProject(slug, view, opts);
}

/**
 * The "Filed SP-n" pod (SP-223): the new ticket's id, linked, and the names
 * of any files that went up with it. It floats centred on the Tasks
 * heading's row, out of the page flow, so nothing moves; the stylesheet
 * holds it 3 seconds and fades it over the next 1, and wireFiledPod takes
 * it off the page once it has faded.
 */
export function filedPod(filed, uploaded) {
  const names = uploaded.map((n) => `<strong>${escapeHtml(n)}</strong>`).join(', ');
  return `<output class="filed-pod">Filed <a href="/t/${encodeURIComponent(filed)}">${escapeHtml(filed)}</a>${uploaded.length ? `. Uploaded ${names}` : ''}</output>`;
}

/** How long the filed pod stays on the page: 3 seconds shown, 1 fading. */
const FILED_POD_MS = 4000;

/** Take the filed pod off the page once it has faded, so it catches no clicks. */
export function wireFiledPod() {
  const pod = main.querySelector('.filed-pod');
  if (pod) setTimeout(() => pod.remove(), FILED_POD_MS);
}

/**
 * The lasting line's words about files that did not go up, each by name with
 * why. A warning stays under the toolbar rather than in the fading pod, so it
 * cannot vanish before it is read. Nothing when every file went up.
 */
export function notUploadedNote(notUploaded) {
  if (!notUploaded.length) return '';
  return ` <span class="error">Not uploaded: ${notUploaded.map((f) => `<strong>${escapeHtml(f.name)}</strong> (${escapeHtml(f.why)})`).join(', ')}. The ticket is filed without ${notUploaded.length === 1 ? 'it' : 'them'}.</span>`;
}

/** The line under the filter bar after a filing that had a warning (SP-669: shared by List, Lanes and the Console), or ''. */
export function filedNote(filed, unchecked, notUploaded) {
  return filed && (unchecked || notUploaded.length) ? `<p class="filed-note">${unchecked ? UNCHECKED_NOTE : ''}${notUploadedNote(notUploaded)}</p>` : '';
}

/** The lasting line's words when the Add Task box's project check could not run. */
export const UNCHECKED_NOTE = 'The project check could not run, so it went into the project picked.';

/** The draft kept for the Add Task box, or empty fields. */
function savedDraft() {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? '{}');
    return { title: String(d.title ?? ''), description: String(d.description ?? ''), priority: PRIORITY_ORDER.includes(d.priority) ? d.priority : '' };
  } catch { return { title: '', description: '', priority: '' }; }
}

/** The Add Task box's kept title mode (titleModeOf): Suggest a Title unless Write My Own Title was left picked. */
function savedTitleMode() {
  try { return titleModeOf(localStorage.getItem(TITLE_MODE_KEY)); } catch { return 'suggest'; }
}

/** What the box says when the title suggester did not answer at all (no word from the tracker). */
const SUGGEST_UNANSWERED = 'No titles could be suggested: the tracker did not answer. Write your own title.';

/**
 * The Tasks page's Add Task box: a title and a description, filed into
 * `shown`, the project the page is showing, in `Requested`, which no loop
 * builds from, unassigned and under the signed-in person. What he types is
 * kept in this browser as he types it, so a refused submit, a sign-out or a
 * reload never loses it; the box stays shut on a reload and the kept
 * text is there when he opens it; it is forgotten once the ticket is filed, and the page redraws
 * with the box closed and the new ticket in its stage.
 *
 * The title is picked from suggestions (SP-248). A toggle at the top picks
 * how: Suggest a Title shows only the Description (required), Write My Own
 * Title shows the Title too. The toggle is kept in this browser beside the
 * draft and outlives a filing. In Suggest a Title the first submit
 * ("Suggest Titles") sends the words to the title suggester
 * (`/tickets/suggest-titles`) and shows its five titles as a choice list.
 * In Write My Own Title the button reads "Submit Task" from the start and
 * files his title as typed; a "Suggest Titles" button beside it asks for
 * the list anyway, his own title first. "Suggest Again" asks for a fresh
 * five, the words untouched. Editing the words after that puts the box back
 * to its first stage, so a list never names stale words. When
 * the suggester fails, the box says why in one line and shows the Title
 * field, and the next submit files what he types there. The picked title
 * is filed exactly as shown.
 *
 * Before filing, the box asks the server whether the words fit another
 * project better (tracker/projectGuess.mjs). If one does, the
 * question box asks "Did you mean for that to be associated with project
 * X?": File in X files there and opens X's board; Keep in files here;
 * closing it files nothing and leaves the text in the form. A check that
 * fails never stops the filing: the task goes into the project shown and
 * the note says the check could not run.
 *
 * With no `shown` (All Projects, SP-402) the box has a Project picker of its
 * own, and asks for one before it suggests a title or files: it never
 * guesses. Filed, the page draws All Projects again with the new ticket.
 *
 * `tasks` is the open tasks the page already read, for the right column
 * (wireClosest); null when it read none. `ticketId` is the ticket the page
 * shows, if any: with nothing typed, the column relates to it.
 */
export function wireAddTask(shown, view, adding, tasks = null, ticketId = null) {
  const box = main.querySelector('section.add-task');
  const form = box.querySelector('form.request');
  const title = form.querySelector('#title');
  const description = form.querySelector('#description');
  const files = form.querySelector('#files');
  const ownTitle = form.querySelector('.own-title');
  const modes = [...box.querySelectorAll('input[name="title-mode"]')];
  const priority = box.querySelector('#add-priority');
  const choices = form.querySelector('fieldset.title-choices');
  const choiceList = choices.querySelector('.choices');
  const button = form.querySelector('button.submit-task');
  const again = form.querySelector('button.suggest-again');
  const pickProject = box.querySelector('#add-project');
  // The project the task goes into: the one the box's picker names (null while it reads Pick a Project).
  const target = () => pickProject.value || null;
  wireClosest(box, shown, tasks, ticketId, title, description);
  // The "i" beside Files opens what the picker takes (SP-719): shut by ×, Close, Escape or a click outside, and focus goes back to the "i".
  const filesInfo = main.querySelector('dialog.files-info');
  form.querySelector('button.files-info-open').addEventListener('click', () => filesInfo.showModal());
  filesInfo.addEventListener('click', (e) => { if (clickedOutside(e, filesInfo) || e.target.closest('button')) filesInfo.close(); });
  const draft = savedDraft();
  title.value = draft.title;
  description.value = draft.description;
  // A restored draft is what the fields were drawn with, so the page's beat does not read it as typing (SP-669).
  title.defaultValue = draft.title;
  description.defaultValue = draft.description;
  priority.value = draft.priority;
  for (const o of priority.options) o.defaultSelected = o.selected;
  let mode = savedTitleMode();
  // 'ask': the next submit asks for titles; 'pick': the choice list is up;
  // 'type': the suggester failed, so he types the title himself.
  let stage = 'ask';
  const show = () => {
    for (const m of modes) m.checked = m.value === mode;
    const typing = mode === 'own' || stage === 'type';
    ownTitle.hidden = !typing;
    title.required = typing;
    description.required = mode === 'suggest';
    choices.hidden = stage !== 'pick';
    // Past 'ask' the box holds titles or a typed title the page's beat must not redraw away (SP-669).
    form.toggleAttribute('data-holds-beat', stage !== 'ask');
    if (stage !== 'pick') choiceList.innerHTML = '';
    // Write My Own Title files his title straight away; Suggest Titles beside it is optional.
    const asking = stage === 'ask' && mode === 'suggest';
    again.hidden = asking;
    again.textContent = stage === 'ask' ? 'Suggest Titles' : 'Suggest Again';
    button.textContent = asking ? 'Suggest Titles' : 'Submit Task';
  };
  const firstField = () => (mode === 'own' ? title : description);
  show();
  // Opened by the button, the form's first field takes focus. The page opening
  // it itself (openAddTask) moves nothing: a focused field would hold the
  // Console's beat (SP-669).
  main.querySelector('.add-task-open').addEventListener('click', () => {
    openAddTask(box.hidden);
    if (!box.hidden && !form.hidden) firstField().focus();
  });
  // The × and Close shut the box as pressing Add Task again does: the draft stays, and focus goes back to that button (SP-730).
  for (const shut of box.querySelectorAll('.pane-close')) {
    shut.addEventListener('click', () => {
      openAddTask(false);
      main.querySelector('.add-task-open').focus({ preventScroll: true });
    });
  }
  // The old New request address (adding) always opens on the form, and keeps
  // that side, so the page and the Suggest button agree (SP-303).
  if (adding) showSuggestSide(box, false);
  // Only the old New request address opens the box on load. A kept draft stays in the fields but does not open it (SP-701).
  if (adding) openAddTask();
  const keep = () => {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ title: title.value, description: description.value, priority: priority.value }));
    } catch { /* the form still works; a sign-out would lose the text */ }
  };
  priority.addEventListener('change', keep);
  form.addEventListener('input', (e) => {
    keep();
    // New words make the list stale: ask again. A failed suggestion's typed title stays.
    if (stage === 'pick' && (e.target === title || e.target === description)) {
      stage = 'ask';
      show();
    }
  });
  // Every result goes to the message strip (UI_DOCTRINE 7); a progress line is taken back once the step it names is over.
  let progress = '';
  const say = (text, kind = 'info') => {
    progress = kind === 'error' ? '' : text;
    showMessage({ kind, text });
  };
  const unsay = () => clearMessageIf(progress);
  for (const m of modes) {
    m.addEventListener('change', () => {
      if (!m.checked) return;
      mode = titleModeOf(m.value);
      try { localStorage.setItem(TITLE_MODE_KEY, mode); } catch { /* the box still works; it opens on Suggest a Title next time */ }
      stage = 'ask';
      show();
    });
  }
  const busy = (on) => {
    button.disabled = on;
    again.disabled = on;
  };

  // In All Projects, no project picked yet: say so and send him to the picker.
  const noProject = () => {
    if (target()) return false;
    say('Pick the project this task is for first.', 'error');
    pickProject?.focus();
    return true;
  };
  // Ask for five titles from the words as typed; show them, or say why not and show the Title field.
  const askTitles = async () => {
    if (noProject()) return;
    const slug = target();
    busy(true);
    say('Suggesting titles…');
    let titles;
    try {
      ({ titles } = await api('POST', `/projects/${encodeURIComponent(slug)}/tickets/suggest-titles`,
        mode === 'own' ? { description: description.value, title: title.value } : { description: description.value }));
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn('You were signed out; your request was not filed. What you typed is kept: it will be back in the form once you sign in.');
      stage = 'type';
      show();
      say(err instanceof Refused ? err.message : SUGGEST_UNANSWERED, 'error');
      busy(false);
      title.focus();
      return;
    }
    choiceList.innerHTML = renderTitleChoices({ own: mode === 'own' ? title.value : null, titles });
    stage = 'pick';
    show();
    unsay();
    busy(false);
    choiceList.querySelector('input:checked')?.focus();
  };
  again.addEventListener('click', () => { keep(); askTitles(); });

  const question = main.querySelector('dialog.project-check');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    keep();
    if (stage === 'ask' && mode === 'suggest') return askTitles();
    if (noProject()) return;
    const slug = target();
    // The title as shown: the picked choice, or what he typed (Write My Own Title, or after a failed suggestion).
    const picked = stage === 'pick' ? choiceList.querySelector('input[name="title-choice"]:checked')?.value : title.value;
    if (!picked) {
      say('Pick a title first.', 'error');
      return;
    }
    busy(true);
    say('Checking the project…');
    // The check reads the words and writes nothing; a failed check files here as before.
    let suggest = null;
    let unchecked = false;
    try {
      ({ suggest } = await api('POST', `/projects/${encodeURIComponent(slug)}/tickets/check`, {
        name: picked, description: description.value,
      }));
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn('You were signed out; your request was not filed. What you typed is kept: it will be back in the form once you sign in.');
      unchecked = true;
    }
    let into = slug;
    if (suggest) {
      const choice = await askProject(question, suggest, pickProject.selectedOptions[0]?.textContent);
      if (choice === 'move') into = suggest.slug;
      else if (choice !== 'keep') {
        // Closed: nothing filed, the text and the choice stay in the form.
        unsay();
        busy(false);
        button.focus();
        return;
      }
    }
    say('Filing…');
    let ticket;
    try {
      // Exactly as typed: no trimming, no formatting, the same rule as the reply box.
      ticket = await api('POST', `/projects/${encodeURIComponent(into)}/tickets`, {
        name: picked, description: description.value, status: 'Requested', ...(priority.value ? { priority: priority.value } : {}),
      });
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn('You were signed out; your request was not filed. What you typed is kept: it will be back in the form once you sign in.');
      say(`Not filed: ${err.message}`, 'error');
      busy(false);
      return;
    }
    try { localStorage.removeItem(DRAFT_KEY); } catch { /* nothing kept */ }
    // The next task asks for its project again: never guessed from the last one (SP-402).
    clearBoxPick();
    // The ticket is filed first; then each file goes up on its own, so one
    // that fails is named and the rest, and the ticket, still stand.
    const uploaded = [];
    const notUploaded = [];
    for (const file of [...(files?.files ?? [])]) {
      if (file.size > MAX_FILE) {
        notUploaded.push({ name: file.name, why: 'over 10 MB' });
        continue;
      }
      say(`Filed ${ticket.id}. Uploading ${file.name}…`);
      try {
        await uploadFile(ticket.id, file);
        uploaded.push(file.name);
      } catch (err) {
        if (err instanceof SignedOut) return drawSignIn(`You were signed out; ${ticket.id} was filed, but ${file.name} and any files after it were not uploaded.`);
        notUploaded.push({ name: file.name, why: err.message });
      }
    }
    // Filed in another project: open its board, where the new ticket is. All Projects shows it where it is.
    // So does a page with its own redraw (SP-733): the ticket or the search he was on.
    const moved = openProject(shown, into, view);
    try {
      await drawAgain(() => drawView(shown == null ? null : into, view, { filed: ticket.id, unchecked, uploaded, notUploaded }), { moved });
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn(`You were signed out; ${ticket.id} was filed.`);
      say(`Filed ${ticket.id}, but the page could not be drawn again: ${err.message}`, 'error');
      return;
    }
    // The filing step is over and its result is the "Filed" pod, so take the progress line back.
    unsay();
  });
}

/** Every project's open tasks as Waiting on You last read them, so a redraw shows the list at once. */
let lastTasks = null;

/**
 * Filed in another project from a project's page: the page's address follows
 * the task there (the Console keeps its project in this browser). True when the
 * address moved, so drawAgain renews what the minute's refresh compares with.
 */
function openProject(shown, into, view) {
  if (shown == null || into === shown || typeof view !== 'string') return false;
  if (view === 'console') { try { localStorage.setItem(PROJECT_KEY, into); } catch { /* the Console draws the project it was shown */ } return false; }
  history.pushState(null, '', `/${view}/${encodeURIComponent(into)}`);
  return true;
}

/** How long after typing stops the Related Tasks column asks again. */
export const RELATED_PAUSE_MS = 500;

/**
 * The right column, Related Tasks (SP-778): the tasks that relate to the words
 * being typed (or to the ticket the page shows), most related first, each
 * with its reason, asked of POST /related-tasks. It asks when the box opens,
 * when the project picked changes, and RELATED_PAUSE_MS after typing stops;
 * an answer to older words is thrown away, and the list on screen stays
 * until the next one arrives. With nothing to relate to yet, the column keeps
 * the nearest-to-launch order (SP-721): a one-project board's tickets carry
 * no project, so they are stamped with `shown` (SP-748), and each time the
 * box opens every project's board is read so a pick of another project has
 * its tasks too. A failed search says so in the column; the form still works.
 */
function wireClosest(box, shown, tasks, ticketId, title, description) {
  const area = box.querySelector('.closest-list');
  const pick = box.querySelector('#add-project');
  let known = tasks ? tasks.map((t) => ({ ...t, project: t.project ?? shown })) : lastTasks;
  // Every project's tasks could not be read: said when the pick is a project the page's own tasks do not cover.
  let readFailed = null;
  // The newest answer of the search, and what it said if it failed.
  let related = null;
  let searchFailed = null;
  const named = () => shown == null || !pick.value;
  const draw = () => {
    if (searchFailed) { area.innerHTML = searchFailed; return; }
    if (related && related.basis !== 'none') { area.innerHTML = renderRelated(related.rows, { named: named(), project: pick.value || null }); return; }
    if (readFailed && pick.value && pick.value !== shown) { area.innerHTML = readFailed; return; }
    if (known) area.innerHTML = renderClosest(closestToLaunching(known, { project: pick.value || null }), { named: named(), quiet: NEAREST_LINE });
  };
  let asked = 0;
  const search = async () => {
    const mine = ++asked;
    let answer;
    try {
      answer = await api('POST', '/related-tasks', {
        ...(pick.value ? { project: pick.value } : {}), name: title.value, description: description.value, ...(ticketId ? { ticket: ticketId } : {}),
      }, { unrecorded: true });
    } catch (err) {
      if (mine !== asked) return;
      if (err instanceof SignedOut) { drawSignIn(); return; }
      searchFailed = `<p>The related tasks could not be read: ${escapeHtml(err instanceof Refused ? err.message : SUGGEST_NEXT_UNANSWERED)}</p>`;
      draw();
      return;
    }
    if (mine !== asked) return;
    related = answer;
    searchFailed = null;
    draw();
  };
  let timer = null;
  const later = () => { asked++; clearTimeout(timer); timer = setTimeout(search, RELATED_PAUSE_MS); };
  title.addEventListener('input', later);
  description.addEventListener('input', later);
  pick.addEventListener('change', () => { asked++; draw(); clearTimeout(timer); search(); });
  draw();
  box.addEventListener('pane-open', async () => {
    search();
    if (tasks && shown == null) return;
    if (!known) area.innerHTML = '<p>Reading the tasks…</p>';
    try {
      known = boardTasks(await api('GET', '/all-projects/board', undefined, { unrecorded: true }));
      lastTasks = known;
      readFailed = null;
    } catch (err) {
      if (err instanceof SignedOut) { drawSignIn(); return; }
      readFailed = `<p>The tasks could not be read: ${escapeHtml(err instanceof Refused ? err.message : SUGGEST_NEXT_UNANSWERED)}</p>`;
      if (!(related && related.basis !== 'none') && (!known || (pick.value && pick.value !== shown))) area.innerHTML = readFailed;
      return;
    }
    draw();
  });
}

/** The side the Add Task box was left on (SP-303): true only when it was Suggest Next Tasks. */
export function savedSuggestSwitch() {
  try { return localStorage.getItem(SUGGEST_SWITCH_KEY) === '1'; } catch { return false; }
}

/**
 * SP-303, SP-730: which side of the box shows. With `on`, Suggest Next Tasks,
 * and the green Suggest button reads as pressed; without, the Add Task form.
 * Both sides stay drawn and are only hidden, so a typed draft, a picked title,
 * the suggestions' order and ticks, and a run already going are all still
 * there on switching back. The side is kept in this browser, as the title
 * toggle is, so the minute's redraw and a reload keep the one he picked.
 */
function showSuggestSide(box, on) {
  const toggle = box.querySelector('.suggest-switch');
  toggle.setAttribute('aria-pressed', String(on));
  toggle.textContent = suggestSwitchWord(on);
  box.querySelector('form.request').hidden = on;
  box.querySelector('.suggest-side').hidden = !on;
  try { localStorage.setItem(SUGGEST_SWITCH_KEY, on ? '1' : '0'); } catch { /* the box still works; a reload shows the Add Task side */ }
}

/** The Suggest button names the side a press shows (SP-748): Add Single Task while Suggest Next Tasks shows (SP-822: "Write" did not say it brings the form back), Suggest while the form does. */
function suggestSwitchWord(suggesting) {
  return suggesting ? 'Add Single Task' : 'Suggest Tasks';
}

/** The Suggest button: each press shows the other side. */
function wireSuggestSwitch() {
  const box = main.querySelector('section.add-task');
  const button = box.querySelector('.suggest-switch');
  button.addEventListener('click', () => showSuggestSide(box, button.getAttribute('aria-pressed') !== 'true'));
}

/**
 * Wire the box's Suggest side: the button, and Suggest Next Tasks for
 * `shown`, the project the page shows. With no `shown` (All Projects,
 * SP-723) it reads the project picked in the box's own picker: nothing can
 * be run until one is, and picking another draws that project's part in its
 * place. The pick (render.mjs) never changes the page's own project filter.
 */
export function wireSuggestSide(shown, view) {
  wireSuggestSwitch();
  const box = main.querySelector('section.add-task');
  const pick = box.querySelector('#add-project');
  const wire = () => { if (pick.value) wireSuggestNext(pick.value, view, { shown, keepName: pick.selectedOptions[0].textContent }); };
  pick.addEventListener('change', () => {
    setBoxPick(pick.value || null, shown);
    // The picked option is now the drawn one, so the page's own redraw is not held back by it.
    for (const o of pick.options) o.defaultSelected = o.selected;
    box.querySelector('.suggest-part').innerHTML = pick.value ? renderSuggestPart(pick.value) : '';
    wire();
  });
  wire();
}

/** The Suggest Next Tasks box's kept state for `slug`, or null. */
function savedSuggestState(slug) {
  try { return JSON.parse(localStorage.getItem(SUGGEST_STATE_KEY) ?? '{}')[slug] ?? null; } catch { return null; }
}

/** Keep `state` as `slug`'s Suggest Next Tasks state in this browser. */
function keepSuggestState(slug, state) {
  try {
    const all = JSON.parse(localStorage.getItem(SUGGEST_STATE_KEY) ?? '{}');
    all[slug] = state;
    localStorage.setItem(SUGGEST_STATE_KEY, JSON.stringify(all));
  } catch { /* the box still works; a redraw starts the list over */ }
}

/** The type picked for `slug`'s next-tasks runs, or '' for any. */
export function savedSuggestType(slug) {
  try { return JSON.parse(localStorage.getItem(SUGGEST_TYPE_KEY) ?? '{}')[slug] ?? ''; } catch { return ''; }
}

/** Keep `type` as `slug`'s picked type in this browser. */
function keepSuggestType(slug, type) {
  try {
    const all = JSON.parse(localStorage.getItem(SUGGEST_TYPE_KEY) ?? '{}');
    all[slug] = type;
    localStorage.setItem(SUGGEST_TYPE_KEY, JSON.stringify(all));
  } catch { /* the picker still works; a reload shows Any Type */ }
}

/** Whether `slug`'s next-tasks runs leave out the operator's own steps (SP-563). */
export function savedSuggestLeaveOut(slug) {
  try { return JSON.parse(localStorage.getItem(SUGGEST_LEAVE_KEY) ?? '{}')[slug] === true; } catch { return false; }
}

/** Keep `leave` as `slug`'s Leave Out My Own Steps tick in this browser. */
function keepSuggestLeaveOut(slug, leave) {
  try {
    const all = JSON.parse(localStorage.getItem(SUGGEST_LEAVE_KEY) ?? '{}');
    all[slug] = leave;
    localStorage.setItem(SUGGEST_LEAVE_KEY, JSON.stringify(all));
  } catch { /* the checkbox still works; a reload shows it unticked */ }
}

/** The answer picked for `slug`'s next-tasks runs: 'map', or 'tasks'. */
export function savedSuggestShape(slug) {
  try { return JSON.parse(localStorage.getItem(SUGGEST_SHAPE_KEY) ?? '{}')[slug] === 'map' ? 'map' : 'tasks'; } catch { return 'tasks'; }
}

/** Keep `shape` as `slug`'s picked answer in this browser. */
function keepSuggestShape(slug, shape) {
  try {
    const all = JSON.parse(localStorage.getItem(SUGGEST_SHAPE_KEY) ?? '{}');
    all[slug] = shape;
    localStorage.setItem(SUGGEST_SHAPE_KEY, JSON.stringify(all));
  } catch { /* the picker still works; a reload shows Tasks */ }
}

/** The guidance typed for `slug`'s next-tasks runs, or ''. */
export function savedSuggestGuidance(slug) {
  try { return JSON.parse(localStorage.getItem(SUGGEST_GUIDANCE_KEY) ?? '{}')[slug] ?? ''; } catch { return ''; }
}

/** Keep `text` as `slug`'s typed guidance in this browser. */
function keepSuggestGuidance(slug, text) {
  try {
    const all = JSON.parse(localStorage.getItem(SUGGEST_GUIDANCE_KEY) ?? '{}');
    all[slug] = text;
    localStorage.setItem(SUGGEST_GUIDANCE_KEY, JSON.stringify(all));
  } catch { /* the field still works; a reload shows it empty */ }
}

/** What the box says when a suggestion run could not be started or read (no word from the tracker). */
const SUGGEST_NEXT_UNANSWERED = 'the tracker did not answer.';

/**
 * SP-251: the Tasks page's Suggest Next Tasks box, beside Add Task. Its
 * button starts a run of the next-task suggester (POST
 * /projects/<slug>/suggest-next, tracker/nextSuggest.mjs); while it runs
 * the box says so and checks back every SUGGEST_POLL_MS. When the page
 * opens it shows the last list on its own (GET), and opens itself when
 * a run is going or a list has rows still to file.
 *
 * Each suggestion is a row (renderSuggestRows). Dragging a row, the arrow
 * keys on its handle, or a number from its dropdown moves it there and the
 * rest renumber (moveSuggestion). The order, the ticks and what was filed
 * are kept in this browser per project, for that run (suggestState), so a
 * redraw keeps them.
 *
 * "File in This Order" files each kept row not yet filed (filingPlan) the
 * way the Add Task box does: the project check, then POST .../tickets in
 * Requested, title and description as shown. Then every kept row's ticket
 * gets its place, in the order shown (POST .../tickets/order, one call per
 * project they went into). A step that fails says which and stops; each
 * filed ticket is kept at once, so pressing it again files nothing twice.
 * A failed run says why and offers Try Again.
 *
 * The Type picker beside the button (SP-544) asks for one type of task; the
 * choice is kept per project, and a run's line names the type it was for.
 *
 * With two or more kept, unfiled rows marked as the operator's own (SP-563),
 * "File My Steps as One Checklist" files them as one Requested ticket, and
 * each of those rows then names it. The Leave Out My Own Steps checkbox
 * beside the Type picker, kept per project, asks for a run without them.
 *
 * The Guidance field above it (SP-545) is sent with the run when filled in,
 * kept per project as typed, and a run shows the guidance it was asked with.
 *
 * The Answer picker asks for Tasks or a Map, kept per project; Map turns the
 * Type picker off and the Guidance box names the subject. A finished map is
 * drawn in place of the rows, and "File as One Ticket" files it as one
 * Documentation ticket in Requested, after the same project check. What it
 * filed is kept for that run, so pressing it again files nothing twice.
 *
 * `shown` is the project the page shows, null for All Projects (SP-723), so
 * a redraw after filing stays on the page as it was; `keepName` then names
 * the picked project in the project check's Keep button.
 */
function wireSuggestNext(slug, view, { shown = slug, keepName = null } = {}) {
  // The Suggest Next Tasks part of the Add Task box (SP-303), and the box it folds in.
  const box = main.querySelector('section.add-task .suggest-next');
  const run = box.querySelector('button.suggest-run');
  const runNote = box.querySelector('.run-note');
  const runRow = box.querySelector('.run-row');
  const typeLabel = box.querySelector('label.suggest-type');
  const typePick = typeLabel.querySelector('select');
  const leaveLabel = box.querySelector('label.suggest-leave-out');
  const leaveOut = leaveLabel.querySelector('input');
  const shapeLabel = box.querySelector('label.suggest-shape');
  const shapePick = shapeLabel.querySelector('select');
  const mapBox = box.querySelector('.suggest-map');
  const mapRow = box.querySelector('.map-row');
  const mapButton = box.querySelector('button.file-map');
  const mapFiled = box.querySelector('.map-filed');
  const guidanceLabel = box.querySelector('label.suggest-guidance');
  const guidance = guidanceLabel.querySelector('textarea');
  const guidanceOver = guidanceLabel.querySelector('.guidance-over');
  const guidedBy = box.querySelector('.guided-by');
  const list = box.querySelector('ol.suggestions');
  const fileRow = box.querySelector('.file-row');
  const fileButton = box.querySelector('button.file-order');
  const mineButton = box.querySelector('button.file-mine');
  // What filing says goes to the message strip (UI_DOCTRINE 7); `lastFiled` is the last one, shown again after the redraw that follows a filing.
  let lastFiled = { kind: 'info', text: '' };
  const report = (text, kind = 'info') => {
    lastFiled = { kind, text };
    showMessage(lastFiled);
  };
  const finish = (text, kind) => report(text, kind === 'error' ? 'error' : 'success');
  const question = main.querySelector('dialog.project-check');
  const path = `/projects/${encodeURIComponent(slug)}/suggest-next`;
  let suggestions = [];
  // The project's GitHub repository, from the latest run's answer: where a suggestion's file links go (SP-305).
  let repo = null;
  // The kept run the rows shown came from, which a ticket filed from them names.
  let runId = null;
  let state = null;
  // The finished map shown, and what was filed from it ({ at, mapFiled }), or null for a task run.
  let map = null;
  let mapState = null;
  let polling = false;
  let filing = false;
  // All Projects: the box's project stays put while its rows are being filed (SP-723).
  const pick = main.querySelector('section.add-task #add-project');
  const setFiling = (on) => {
    filing = on;
    pick.disabled = on;
  };
  // The page drawn again after filing. The pick stays put until the new page is up, so what was filed is never said under another project.
  const redrawFiled = async () => {
    pick.disabled = true;
    try {
      clearBoxPick();
      const moved = openProject(shown, slug, view);
      await drawAgain(() => drawView(shown == null ? null : slug, view), { moved });
    } finally { pick.disabled = false; }
  };
  // A run is going: File in This Order's end must not turn the Suggest button back on.
  let running = false;
  // A run's answer that came while filing: drawn when filing ends, so the
  // filing loop never writes into rows it did not plan from.
  let held;
  const say = (el, text, kind = 'quiet') => {
    el.classList.remove('quiet', 'error');
    if (text && kind) el.classList.add(kind);
    el.textContent = text;
  };
  const save = () => keepSuggestState(slug, state);

  // The checklist button shows only with two or more of his own rows still to file.
  const drawMine = () => {
    mineButton.hidden = !state || ownRows(suggestions, state).length < 2;
    mineButton.disabled = running || filing;
  };

  // Draw the rows from `state`, putting focus back on a moved row's handle.
  const drawRows = (focusIndex = null) => {
    list.innerHTML = state ? renderSuggestRows(suggestions, state) : '';
    fileRow.hidden = !state;
    drawMine();
    // SP-319: with suggestions showing, the one run button (Suggest Again)
    // sits at the right of the bottom row, across from File in This Order;
    // with none, it is back at the top. Its status line stays at the top.
    if (state) { if (run.parentNode !== fileRow) fileRow.append(run); }
    else if (run.parentNode !== runRow) runRow.prepend(run);
    // The Type picker and the checkbox stay just before the button, wherever the button is.
    run.before(leaveLabel);
    leaveLabel.before(typeLabel);
    typeLabel.before(shapeLabel);
    // Guidance sits just above the row that holds them; moved only when it
    // is elsewhere, so a redraw of the rows never takes focus from it.
    const row = state ? fileRow : runRow;
    if (guidanceLabel.nextElementSibling !== (state ? fileRow : runRow)) row.before(guidanceLabel);
    if (focusIndex != null) list.querySelector(`li[data-index="${focusIndex}"] .drag-handle`)?.focus();
  };
  let moveTimer;
  const move = (from, to, focus = false) => {
    // While filing, put a changed dropdown back as it was.
    if (filing) { drawRows(); return; }
    const index = state.order[from];
    // A row being moved holds the page's beat for a while after the last move (SP-669).
    list.setAttribute('data-holds-beat', '');
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => list.removeAttribute('data-holds-beat'), 10_000);
    state.order = moveSuggestion(state.order, from, to);
    save();
    drawRows(focus ? index : null);
  };
  const placeOf = (li) => state.order.indexOf(Number(li.dataset.index));

  // Draw the map, its button, and the ticket it was filed as.
  const drawMap = () => {
    mapBox.hidden = !map;
    mapRow.hidden = !map;
    mapBox.innerHTML = map ? renderSuggestMap(map, { repo }) : '';
    const filed = mapState?.mapFiled;
    mapButton.disabled = running || filing || Boolean(filed);
    mapFiled.innerHTML = filed ? `Filed <a href="/t/${encodeURIComponent(filed.id)}">${escapeHtml(filed.id)}</a>` : '';
  };

  // A run's answer, as drawn: running (check back), failed (Try Again), or done (the rows).
  const show = (latest) => {
    if (!box.isConnected) return;
    if (filing) { held = latest; return; }
    say(runNote, suggestRunLine(latest), latest?.state === 'failed' ? 'error' : 'quiet');
    guidedBy.textContent = suggestGuidedLine(latest);
    guidedBy.hidden = !guidedBy.textContent;
    running = latest?.state === 'running';
    run.disabled = running;
    shapePick.disabled = running;
    typePick.disabled = running || shapePick.value === 'map';
    leaveOut.disabled = running || shapePick.value === 'map';
    guidance.disabled = running;
    // While a run is going its rows are about to be replaced: nothing is filed from them.
    fileButton.disabled = running;
    mineButton.disabled = running || filing;
    mapButton.disabled = running || Boolean(mapState?.mapFiled);
    run.textContent = latest?.state === 'failed' ? 'Try Again' : latest?.state === 'done' ? 'Suggest Again' : 'Suggest Next Tasks';
    if (latest?.state === 'done' && latest.shape === 'map' && latest.map) {
      map = latest.map;
      repo = typeof latest.repo === 'string' ? latest.repo : null;
      const kept = savedSuggestState(slug);
      mapState = kept?.at === latest.at ? kept : { at: latest.at, mapFiled: null };
      suggestions = [];
      state = null;
      drawRows();
      drawMap();
    } else if (latest?.state === 'done' && Array.isArray(latest.suggestions)) {
      map = null;
      mapState = null;
      drawMap();
      suggestions = latest.suggestions;
      runId = Number.isInteger(latest.id) ? latest.id : null;
      repo = typeof latest.repo === 'string' ? latest.repo : null;
      state = suggestState(savedSuggestState(slug), latest.at, suggestions.length);
      save();
      drawRows();
    } else if (latest?.state !== 'running') {
      if (latest?.state === 'failed') { suggestions = []; state = null; map = null; mapState = null; drawMap(); }
      drawRows();
    }
    if (latest?.state === 'running') checkBack();
  };
  const read = async () => {
    try {
      return await api('GET', path, undefined, { unrecorded: true });
    } catch (err) {
      if (err instanceof SignedOut) { drawSignIn(); return undefined; }
      if (err instanceof Refused && err.status === 404) return null;
      say(runNote, `Could not read the suggestions: ${err instanceof Refused ? err.message : SUGGEST_NEXT_UNANSWERED}`, 'error');
      return undefined;
    }
  };
  // While a run is going, read again about every SUGGEST_POLL_MS, until it ends or the page is drawn over.
  const checkBack = () => {
    if (polling) return;
    polling = true;
    setTimeout(async () => {
      polling = false;
      if (!box.isConnected) return;
      const latest = await read();
      if (latest === undefined) {
        // Not answered: try again next time round, the line already says so.
        if (box.isConnected) checkBack();
        return;
      }
      show(latest);
    }, SUGGEST_POLL_MS);
  };

  run.addEventListener('click', async () => {
    const over = suggestGuidanceOver(guidance.value);
    if (over) { say(guidanceOver, over, 'error'); guidance.focus(); return; }
    run.disabled = true;
    say(runNote, 'Starting…');
    let started;
    // A map has no type.
    const asked = shapePick.value === 'map' ? { shape: 'map' } : typePick.value ? { type: typePick.value } : {};
    if (shapePick.value !== 'map' && leaveOut.checked) asked.leaveOutOperator = true;
    try {
      ({ run: started } = await api('POST', path, { ...asked, ...(guidance.value.trim() ? { guidance: guidance.value.trim() } : {}) }));
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn('You were signed out; no suggestions were asked for.');
      say(runNote, `No suggestions this time: ${err instanceof Refused ? err.message : SUGGEST_NEXT_UNANSWERED}`, 'error');
      run.textContent = 'Try Again';
      run.disabled = filing;
      return;
    }
    show(started);
  });

  typePick.addEventListener('change', () => {
    keepSuggestType(slug, typePick.value);
    // The picked option is now the drawn one, so the page's own redraw is not held back by it.
    for (const o of typePick.options) o.defaultSelected = o.selected;
  });

  leaveOut.addEventListener('change', () => {
    keepSuggestLeaveOut(slug, leaveOut.checked);
    // What is ticked is now what is drawn, as with the picker above.
    leaveOut.defaultChecked = leaveOut.checked;
  });

  shapePick.addEventListener('change', () => {
    keepSuggestShape(slug, shapePick.value);
    for (const o of shapePick.options) o.defaultSelected = o.selected;
    typePick.disabled = shapePick.value === 'map';
    guidance.placeholder = suggestGuidancePlaceholder(shapePick.value);
    leaveOut.disabled = shapePick.value === 'map';
  });

  // File as One Ticket: the project check, then one Documentation ticket in Requested.
  mapButton.addEventListener('click', async () => {
    if (!map || filing || running || mapState.mapFiled) return;
    const ticketOf = mapTicket(map);
    const filingState = mapState;
    setFiling(true);
    mapButton.disabled = true;
    run.disabled = true;
    const done = (said) => {
      setFiling(false);
      run.disabled = running;
      if (held !== undefined) {
        const latest = held;
        held = undefined;
        show(latest);
      } else drawMap();
      showMessage(said);
    };
    showMessage({ kind: 'info', text: 'Checking the project…' });
    // A check that cannot run files here, and the message says so.
    let suggest = null;
    let unchecked = false;
    try {
      ({ suggest } = await api('POST', `/projects/${encodeURIComponent(slug)}/tickets/check`, ticketOf));
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn('You were signed out; nothing was filed. Press File as One Ticket again once signed in.');
      unchecked = true;
    }
    let into = slug;
    if (suggest) {
      const choice = await askProject(question, suggest, keepName);
      if (choice === 'move') into = suggest.slug;
      else if (choice !== 'keep') return done({ kind: 'info', text: 'Nothing was filed.' });
    }
    showMessage({ kind: 'info', text: 'Filing…' });
    let ticket;
    try {
      ticket = await api('POST', `/projects/${encodeURIComponent(into)}/tickets`, { ...ticketOf, status: 'Requested', type: 'documentation' });
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn('You were signed out; the map may not have been filed. Check the Requested stage before pressing File as One Ticket again.');
      return done({ kind: 'error', text: `Not filed: ${err instanceof Refused ? err.message : SUGGEST_NEXT_UNANSWERED}` });
    }
    // Kept at once, so pressing it again never files it twice.
    filingState.mapFiled = { id: ticket.id, project: into };
    keepSuggestState(slug, filingState);
    const outcome = unchecked
      ? { kind: 'error', text: `Filed ${ticket.id}. The project check could not run, so it went into the project picked.` }
      : { kind: 'success', text: `Filed ${ticket.id}.` };
    done(outcome);
    // The new ticket shows in its stage once the page reads again.
    try {
      await redrawFiled();
      const again = main.querySelector('section.add-task .suggest-next');
      if (again) openAddTask();
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn(`You were signed out; ${ticket.id} was filed.`);
    }
  });

  guidance.addEventListener('input', () => {
    keepSuggestGuidance(slug, guidance.value);
    // What is typed is now what is drawn, as with the picker above.
    guidance.defaultValue = guidance.value;
    say(guidanceOver, suggestGuidanceOver(guidance.value), 'error');
  });
  say(guidanceOver, suggestGuidanceOver(guidance.value), 'error');

  // The i on a row (SP-304): its suggestion's About box, found by the
  // suggestion's own index, so a moved row's i opens its own. Close, Escape
  // or a click outside the box shuts it, and focus goes back to that i.
  const info = main.querySelector('dialog.suggestion-info');
  let infoOpener = null;
  list.addEventListener('click', (e) => {
    const button = e.target.closest('button.suggestion-info-open');
    if (!button) return;
    const suggestion = suggestions[Number(button.dataset.index)];
    if (!suggestion) return;
    infoOpener = button;
    info.querySelector('.suggestion-info-body').innerHTML = renderSuggestionInfo(suggestion, { repo });
    info.showModal();
  });
  // Set, not added: another project picked wires this one shared dialog again.
  info.onclick = (e) => { if (clickedOutside(e, info)) info.close(); };
  info.onclose = () => {
    // A redraw since may have replaced the row: focus the i drawn for the same suggestion.
    const index = infoOpener?.dataset.index;
    infoOpener = null;
    const again = index != null ? list.querySelector(`button.suggestion-info-open[data-index="${index}"]`) : null;
    again?.focus();
  };

  // The dropdown: pick a number, the row goes there.
  list.addEventListener('change', (e) => {
    const li = e.target.closest('li.suggestion');
    if (!li || !state) return;
    if (e.target.matches('select.place')) move(placeOf(li), Number(e.target.value) - 1);
    else if (e.target.matches('.keep input')) {
      // While filing, the plan is already made: a tick now would not be what was filed.
      if (filing) { e.target.checked = !e.target.checked; return; }
      const i = Number(li.dataset.index);
      state.dropped = e.target.checked ? state.dropped.filter((d) => d !== i) : [...new Set([...state.dropped, i])];
      save();
      drawMine();
    }
  });
  // The keyboard: the arrow keys on a row's handle move it up or down one, Home and End to the ends.
  list.addEventListener('keydown', (e) => {
    if (!e.target.matches('.drag-handle') || !state) return;
    const from = placeOf(e.target.closest('li.suggestion'));
    const to = { ArrowUp: from - 1, ArrowDown: from + 1, Home: 0, End: state.order.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    move(from, to, true);
  });
  // The mouse: drag a row onto another and it takes that row's place.
  let dragging = null;
  list.addEventListener('dragstart', (e) => {
    const li = e.target.closest?.('li.suggestion');
    if (!li || filing) return;
    dragging = placeOf(li);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', li.dataset.index);
    li.classList.add('dragging');
  });
  list.addEventListener('dragover', (e) => {
    if (dragging == null || !e.target.closest('li.suggestion')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  });
  list.addEventListener('drop', (e) => {
    const li = e.target.closest('li.suggestion');
    if (dragging == null || !li) return;
    e.preventDefault();
    const from = dragging;
    dragging = null;
    move(from, placeOf(li));
  });
  list.addEventListener('dragend', () => {
    dragging = null;
    for (const li of list.querySelectorAll('.dragging')) li.classList.remove('dragging');
  });

  // What a ticket filed from these rows says it came from; a server from before kept runs sends no id.
  const fromRun = (rows) => (runId == null ? {} : { suggestion: { run: runId, places: rows.map((i) => i + 1) } });

  // File My Steps as One Checklist: his own kept rows, as one Requested ticket in this project.
  mineButton.addEventListener('click', async () => {
    if (!state || filing || running) return;
    const rows = ownRows(suggestions, state);
    if (rows.length < 2) return;
    const ticketOf = checklistTicket(suggestions, rows, state.at);
    setFiling(true);
    fileButton.disabled = true;
    mineButton.disabled = true;
    run.disabled = true;
    const done = (text, kind) => {
      setFiling(false);
      fileButton.disabled = running;
      run.disabled = running;
      if (held !== undefined) {
        const latest = held;
        held = undefined;
        show(latest);
      } else drawRows();
      finish(text, kind);
    };
    report('Filing your steps as one checklist…');
    let ticket;
    try {
      ticket = await api('POST', `/projects/${encodeURIComponent(slug)}/tickets`, { ...ticketOf, status: 'Requested', ...fromRun(rows) });
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn('You were signed out; the checklist may not have been filed. Check the Requested stage before pressing File My Steps as One Checklist again.');
      return done(`Not filed: ${err instanceof Refused ? err.message : SUGGEST_NEXT_UNANSWERED}`, 'error');
    }
    // Kept at once, so neither button files these rows again.
    for (const i of rows) state.filed[i] = { id: ticket.id, project: slug };
    save();
    const said = `Filed ${ticket.id}: ${rows.length} of your steps as one checklist.`;
    done(said, 'quiet');
    // The new ticket shows in its stage once the page reads again; the box keeps its rows and says what was filed.
    try {
      await redrawFiled();
      const again = main.querySelector('section.add-task .suggest-next');
      if (again) {
        openAddTask();
        showMessage({ kind: 'success', text: said });
      }
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn(`You were signed out after filing: ${said}`);
    }
  });

  // File in This Order: file what is kept and not yet filed, then put the kept ones still waiting in order.
  fileButton.addEventListener('click', async () => {
    if (!state || filing || running) return;
    const plan = filingPlan(state);
    if (!plan.kept.length) {
      report('Tick at least one suggestion to file.', 'error');
      return;
    }
    setFiling(true);
    fileButton.disabled = true;
    mineButton.disabled = true;
    run.disabled = true;
    const done = (text, kind) => {
      setFiling(false);
      fileButton.disabled = running;
      run.disabled = running;
      // A run that answered while filing is drawn now, over the rows just filed from.
      if (held !== undefined) {
        const latest = held;
        held = undefined;
        show(latest);
      } else drawRows();
      finish(text, kind);
    };
    const filedNow = [];
    const unchecked = [];
    const named = () => (filedNow.length ? `Filed ${andList(filedNow)}. ` : '');
    const uncheckedLine = () => (unchecked.length
      ? `The project check could not run for ${andList(unchecked.map((t) => `"${t}"`))}, so ${unchecked.length === 1 ? 'it' : 'they'} went into the project picked. `
      : '');
    for (const i of plan.file) {
      const s = suggestions[i];
      report(`${named()}Checking the project for "${s.title}"…`);
      // The same check as Add Task; one that cannot run files here, and the note says so.
      let suggest = null;
      try {
        ({ suggest } = await api('POST', `/projects/${encodeURIComponent(slug)}/tickets/check`, { name: s.title, description: s.description ?? '' }));
      } catch (err) {
        if (err instanceof SignedOut) return drawSignIn(`You were signed out; ${filedNow.length ? `${andList(filedNow)} ${filedNow.length === 1 ? 'was' : 'were'} filed and the rest were not` : 'nothing was filed'}. Press File in This Order again once signed in.`);
        unchecked.push(s.title);
      }
      let into = slug;
      if (suggest) {
        const choice = await askProject(question, suggest, keepName);
        if (choice === 'move') into = suggest.slug;
        else if (choice !== 'keep') return done(`${named()}${uncheckedLine()}Stopped before "${s.title}": nothing more was filed, and no order was set. Press File in This Order again to go on.`, 'error');
      }
      report(`${named()}Filing "${s.title}"…`);
      let ticket;
      try {
        ticket = await api('POST', `/projects/${encodeURIComponent(into)}/tickets`, { name: s.title, description: s.description ?? '', status: 'Requested', ...fromRun([i]) });
      } catch (err) {
        if (err instanceof SignedOut) return drawSignIn(`You were signed out; "${s.title}" may not have been filed. Check the Requested stage before pressing File in This Order again.`);
        return done(`${named()}${uncheckedLine()}Not filed: "${s.title}": ${err instanceof Refused ? err.message : SUGGEST_NEXT_UNANSWERED} No order was set. Press File in This Order again to file the rest.`, 'error');
      }
      // Kept at once, so a retry never files it again.
      state.filed[i] = { id: ticket.id, project: into };
      save();
      filedNow.push(ticket.id);
    }
    // Tickets an earlier press filed may have moved on since: read each back, so only the ones still waiting get a place.
    const now = {};
    const fresh = new Set(plan.file);
    for (const i of plan.kept) {
      if (fresh.has(i) || !state.filed[i]) continue;
      const f = state.filed[i];
      try {
        now[i] = await api('GET', `/tickets/${encodeURIComponent(f.id)}`, undefined, { unrecorded: true });
      } catch (err) {
        if (err instanceof SignedOut) return drawSignIn(`You were signed out; ${named() || 'nothing new was filed. '}Their order was not set: press File in This Order again once signed in.`);
        if (err instanceof Refused && err.status === 404) { now[i] = null; continue; }
        return done(`${named()}${uncheckedLine()}Their order was not set: ${f.id} could not be read (${err instanceof Refused ? err.message : SUGGEST_NEXT_UNANSWERED}) Press File in This Order again: nothing is filed twice.`, 'error');
      }
    }
    const order = orderPlan(plan.kept, state.filed, now);
    // A ticket that is gone is unticked, so no later press names it and every later order call can still work.
    if (order.gone.length) {
      state.dropped = [...new Set([...state.dropped, ...order.gone.map((g) => g.index)])];
      save();
    }
    // Rows filed as one checklist share a ticket: it is named once.
    const gone = [...new Set(order.gone.map((t) => t.id))];
    const aside = [
      order.leftAlone.length ? `${andList(order.leftAlone.map((t) => t.id))} ${order.leftAlone.length === 1 ? 'is' : 'are'} already past Requested, so ${order.leftAlone.length === 1 ? 'its' : 'their'} place was left alone.` : '',
      gone.length ? `${andList(gone)} ${gone.length === 1 ? 'is' : 'are'} no longer in this project (deleted or moved), so ${gone.length === 1 ? 'it was' : 'they were'} left out of the order and unticked.` : '',
    ].filter(Boolean).join(' ');
    report(`${named()}Setting their order…`);
    for (const [project, ids] of order.byProject) {
      try {
        await api('POST', `/projects/${encodeURIComponent(project)}/tickets/order`, { ids });
      } catch (err) {
        if (err instanceof SignedOut) return drawSignIn(`You were signed out; ${named() || 'nothing new was filed. '}Their order was not set: press File in This Order again once signed in.`);
        return done(`${named()}${uncheckedLine()}Their order was not set (${andList(ids)}): ${err instanceof Refused ? err.message : SUGGEST_NEXT_UNANSWERED} Press File in This Order again: nothing is filed twice.`, 'error');
      }
    }
    const ordered = [...order.byProject.values()].flat();
    const inOrder = ordered.length ? `In order: ${ordered.join(', ')}.` : 'No order was set: none of them is still in Requested.';
    done(`${named() || 'Nothing new to file. '}${uncheckedLine()}${inOrder}${aside ? ` ${aside}` : ''}`, unchecked.length || order.gone.length ? 'error' : 'quiet');
    // The new tickets show in their stage once the page reads again; the box keeps its rows and says what was filed.
    const note = lastFiled.text;
    try {
      await redrawFiled();
      if (main.querySelector('section.add-task .suggest-next')) {
        openAddTask();
        showMessage(lastFiled);
      }
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn(`You were signed out after filing: ${note}`);
    }
  });

  // On opening the page: the last list, on its own.
  (async () => {
    const latest = await read();
    if (!latest || !box.isConnected) return;
    show(latest);
    // A run or unfiled rows are drawn, but the box stays shut until he opens it (SP-701).
  })();
}

/**
 * Whether a click landed outside an open dialog. One on the backdrop lands on
 * the dialog itself; one on its own padding does too, so only a click beyond
 * its edges counts.
 */
function clickedOutside(e, dialog) {
  if (e.target !== dialog) return false;
  const r = dialog.getBoundingClientRect();
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
}

/**
 * Ask in the Tasks page's question box whether the task belongs to
 * `suggest`, the project its words fit better. Answers 'move' (File in X),
 * 'keep' (Keep in the project shown) or '' (closed: file nothing).
 */
function askProject(question, suggest, keepName = null) {
  question.querySelector('.project-name').textContent = suggest.name;
  question.querySelector('button[value="move"]').textContent = `File in ${suggest.name}`;
  // All Projects: Keep names the project picked in the box, not the page's.
  if (keepName) question.querySelector('button[value="keep"]').textContent = `Keep in ${keepName}`;
  question.returnValue = '';
  return new Promise((resolve) => {
    question.addEventListener('close', () => resolve(question.returnValue), { once: true });
    question.showModal();
  });
}
