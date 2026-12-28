/**
 * The ticket page (/t/<id>): one ticket, its trail, comments and actions, and its edit panel.
 *
 * Part of Dane's page: app.mjs is the entry the page loads, holds what
 * every page shares (signing in, the API call, the header, routing and the
 * message strip) and imports this file. Moved out of app.mjs unchanged
 * (Spirality SP-352), so a ticket that changes one page no longer edits the
 * same file as a ticket that changes another.
 */
import { closeQuestion, deleteQuestion, deleteRefusal, escapeHtml, mergeQuestion, renderCommands, renderComment, renderFilesMade, renderDeleteAction, renderEditPanel, loopHasIt, renderCommentForm, MOVED_MESSAGE, renderMarkdown, renderCloseAction, renderGoAction, goQuestion, renderPickAction, renderWordsAction, renderChatAction, renderBugReportActions, approveQuestion, rejectQuestion, changeProblem, REJECT_COMMENT, WONT_DO_TAG, renderMergeAction, renderAnswerIn, renderHeldUp, renderSharedFiles, statusLabel, renderQuickAction, renderUploadForm, uploadEach, duplicateUploads } from './render.mjs';
import { api, setTitle, when, me, renderAttachments, main, sinceTime, refreshing, tasksHeader, route, SignedOut, drawSignIn, drawAgain, Refused, showMessage, clearMessageIf, MAX_FILE, uploadFile, viewSwitch, wirePipeline, refreshPipeline } from './app.mjs';
import { wireAddTask, wireSuggestSide, wireFiledPod } from './page-add-task.mjs';
import { field } from './page-projects.mjs';
import { wireCopyButtons } from './page-tasks.mjs';
import { askFirst } from './page-dialog.mjs';

/**
 * One ticket. A person signed in also gets the Change panel above the
 * description: each change is sent on its own with the ticket's version as
 * `ifVersion`, and the page is then drawn again from the server, so what it
 * shows is what was stored. `said` is a line to show after that redraw:
 * `{ field, text, error }`, `field` naming what was saved (none: the text
 * alone), or `{ message }`, a message for the strip
 * (showMessage's own shape), as Upload reports. `kept` is what was typed and not saved
 * when a save redrew the page (wireEditPanel's `typed`), put back as it was.
 * The rest is what the Add Task box just filed from this page (SP-733).
 */
export async function drawTicket(id, said = null, kept = null, { filed = null, unchecked = false, uploaded = [], notUploaded = [] } = {}) {
  const [t, { projects }] = await Promise.all([
    api('GET', `/tickets/${encodeURIComponent(id)}/thread`),
    api('GET', '/projects'),
  ]);
  const others = projects.filter((p) => p.slug !== t.project);
  setTitle(`${t.name} · Tracker`);
  const comments = t.comments.map((c) => `
    <article class="comment${c.machine ? ' machine' : ''}">
      <div class="by">
        <span class="author">${escapeHtml(c.author.actsFor ? `${c.author.name}, for ${c.author.actsFor.name}` : c.author.name)}</span>${c.machine ? '<span class="tag">loop</span>' : ''}
        · ${escapeHtml(when(c.createdAt))}${c.parent != null ? ` · a reply to comment ${escapeHtml(c.parent)}` : ''}
      </div>
      ${renderComment(c.body, { operatorName: me?.name })}
    </article>`).join('');
  // The ticket itself, always open in the right column. While a loop has it
  // (SP-291) nothing asks him for a reply, so the right column also carries
  // any actions, and the Add Comment box sits in the left column under the status line. In his two
  // statuses (SP-416) everything he needs to act sits on the left, in one
  // pod: his title, the status line and straight under it the actions
  // (SP-424), then his words and the loop's brief; the right column holds
  // the commands, the files made and the rest of the ticket.
  const inline = loopHasIt(t);
  // SP-593: the file picker is on the left, a person's only: under his move's controls, or at the foot of the column.
  const upload = me?.kind === 'human' ? renderUploadForm() : '';
  // The page opens with the standard Tasks header (SP-733), no tab marked current; one ticket has nothing to filter, so it has no filter bar.
  // The id, project, status and assignee head the first box, inside it, so that box starts level with the pod on the left.
  const description = `<section class="description">${renderMarkdown(t.description) || '<p class="quiet">No description.</p>'}</section>`;
  const ticketBody = `
      <div class="ticket-box">
      <p class="meta">
        <span>${escapeHtml(t.id)}</span><span>${escapeHtml(t.projectName)}</span>
        <span>${escapeHtml(statusLabel(t))}</span>
        <span>${t.assignee ? `assigned to ${escapeHtml(t.assignee.name)}` : 'not assigned'}</span>
      </p>
      ${renderSharedFiles(t)}
      ${me?.kind === 'human' ? `${renderEditPanel(t)}
      </div>
      ${description}` : `${description}
      </div>`}
      ${renderAttachments(t)}
      <h2 id="comments">Comments</h2>
      ${comments || '<p class="quiet">No comments yet.</p>'}
      <h2>Copy to Another Project</h2>
      ${others.length ? `
      <form class="copy">
        <p class="hint" id="copy-to-hint">A new ticket with this title and description, in Requested there. This ticket stays exactly as it is.</p>
        <div class="row">
          <label for="copy-to">Copy To</label>
          <select id="copy-to" aria-describedby="copy-to-hint">${others.map((p) => `<option value="${escapeHtml(p.slug)}">${escapeHtml(p.name)}</option>`).join('')}</select>
          <button type="submit" class="btn">Copy</button>
        </div>
      </form>` : '<p class="quiet">There is no other project to copy into yet.</p>'}`;
  const actions = `
      ${renderAnswerIn(t)}
      ${renderMergeAction(t)}
      ${renderCloseAction(t)}
      ${renderGoAction(t)}
      ${renderPickAction(t)}
      ${renderWordsAction(t)}
      ${renderChatAction(t)}
      ${renderBugReportActions(t)}`;
  main.innerHTML = `${tasksHeader({
    step: 'Task Details',
    title: `Task Details: ${t.id}`,
    tabs: viewSwitch(t.project, null),
    projects,
    project: t.project,
    projectName: t.projectName,
    filed,
    uploaded,
    unchecked,
    notUploaded,
  })}
    <section class="quick${inline ? ' loop-has' : ' his-move'}">
      ${renderHeldUp(t, sinceTime)}
      <div class="ask${inline ? '' : ' action-pod'}">${inline ? renderQuickAction(t, { upload, titleStar: true, comment: renderCommentForm(t) }) : renderQuickAction(t, { actions, upload, titleStar: true })}</div>
      <div class="act">
      ${renderCommands(t)}
      ${inline ? actions : renderFilesMade(t)}
      <div class="details">${ticketBody}</div>
      ${renderDeleteAction(t)}
      </div>
    </section>
    ${inline ? renderFilesMade(t) : ''}`;
  wireCopyButtons();
  wirePipeline();
  refreshPipeline();
  // Arrived by the bus count in the header: go to the comments, where the posts are.
  if (location.hash === '#comments' && !refreshing && !filed) {
    document.getElementById('comments').scrollIntoView({ block: 'start' });
  }
  // SP-290: the status line's "i" opens and closes on a tap or Enter; hover and keyboard focus show it too (app.css).
  const statusInfo = main.querySelector('.status-info');
  statusInfo?.addEventListener('click', () => statusInfo.setAttribute('aria-expanded', String(statusInfo.getAttribute('aria-expanded') !== 'true')));
  statusInfo?.addEventListener('keydown', (e) => { if (e.key === 'Escape') statusInfo.setAttribute('aria-expanded', 'false'); });
  const copyForm = main.querySelector('form.copy');
  copyForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = copyForm.querySelector('button');
    button.disabled = true;
    showMessage({ kind: 'info', text: 'Copying…' });
    try {
      const copy = await api('POST', `/tickets/${encodeURIComponent(t.id)}/clone`, { project: copyForm.querySelector('#copy-to').value });
      history.pushState(null, '', `/t/${encodeURIComponent(copy.id)}`);
      await route();
      // A timed redraw running meanwhile makes route() keep the strip; the progress line goes once the step ends.
      clearMessageIf('Copying…');
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn('You were signed out; the ticket was not copied.');
      showMessage({ kind: 'error', text: `Not copied: ${err.message}` });
      button.disabled = false;
    }
  });
  // After any successful post from this page (the reply box, Merge, Close,
  // Go): the page kept at the top. The new reply is already in the open
  // comments on the right (SP-416: there is no fold to open).
  const afterPost = () => {
    window.scrollTo(0, 0);
  };
  // Merge, Close and Go: his word from the server (the project config's merge
  // phrase, the relay's close word, the intake card's go word), posted as his own reply through the
  // same call the reply box uses. The relay acts on it; the page never moves
  // a status itself.
  const wordButton = (selector, question, word, signedOut) => {
    const form = main.querySelector(selector);
    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const button = form.querySelector('button');
      // The go-ahead button is named for the act the page's own button names (its word comes from the server, never spelled here).
      if (!await askFirst({ question, button: button.textContent.trim(), tone: 'go' })) return;
      button.disabled = true;
      showMessage({ kind: 'info', text: 'Posting…' });
      try {
        await api('POST', `/tickets/${encodeURIComponent(t.id)}/comments`, { body: word });
        await drawAgain(() => drawTicket(t.id));
        afterPost();
        showMessage({ kind: 'success', text: `Posted “${word}”.` });
      } catch (err) {
        if (err instanceof SignedOut) return drawSignIn(signedOut);
        showMessage({ kind: 'error', text: `Not posted: ${err.message}` });
        button.disabled = false;
      }
    });
  };
  wordButton('form.merge-action', mergeQuestion(t), t.mergePhrase, 'You were signed out; the merge word was not posted.');
  wordButton('form.close-action', closeQuestion(t), t.closePhrase, 'You were signed out; the close word was not posted.');
  wordButton('form.go-action', goQuestion(t), t.goPhrase, 'You were signed out; your go was not posted.');
  // Your Answer (SP-423): the letter he picks, posted as his reply through
  // the same call the reply box uses, as the phone page's dropdown does. It
  // reports in the message strip (UI_DOCTRINE 7): a failed post says so and
  // keeps the page as it was; nothing is called posted that did not save.
  const pickForm = main.querySelector('form.pick-action');
  const pickSelect = pickForm?.querySelector('select');
  // Choosing posts at once (SP-587); the placeholder, value '', posts nothing.
  pickSelect?.addEventListener('change', () => { if (pickSelect.value) pickForm.requestSubmit(); });
  pickForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const letter = pickSelect.value;
    if (!letter) return showMessage({ kind: 'error', text: 'Not posted: there is nothing to send.' });
    if (pickSelect.disabled) return;
    pickSelect.disabled = true;
    showMessage({ kind: 'info', text: 'Posting…' });
    try {
      await api('POST', `/tickets/${encodeURIComponent(t.id)}/comments`, { body: letter });
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn('You were signed out; your answer was not posted.');
      pickSelect.disabled = false;
      pickSelect.value = '';
      return showMessage({ kind: 'error', text: `Not posted: ${err.message}` });
    }
    try {
      await drawAgain(() => drawTicket(t.id));
      afterPost();
      showMessage({ kind: 'success', text: `Posted \u201c${letter}\u201d as your answer.` });
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn('You were signed out; your answer was posted, but the page could not show it.');
      showMessage({ kind: 'error', text: `Posted, but the page could not refresh (${err.message}). Reload to see it.` });
    }
  });
  // The answers the card names, one button each (SP-626): pressing one posts
  // it, with no second question. Reported as the pick list reports.
  const wordButtons = [...main.querySelectorAll('form.words-action button')];
  for (const button of wordButtons) {
    button.addEventListener('click', async () => {
      if (button.disabled) return;
      const answer = button.value;
      for (const b of wordButtons) b.disabled = true;
      showMessage({ kind: 'info', text: 'Posting…' });
      try {
        await api('POST', `/tickets/${encodeURIComponent(t.id)}/comments`, { body: answer });
      } catch (err) {
        if (err instanceof SignedOut) return drawSignIn('You were signed out; your answer was not posted.');
        for (const b of wordButtons) b.disabled = false;
        return showMessage({ kind: 'error', text: `Not posted: ${err.message}` });
      }
      try {
        await drawAgain(() => drawTicket(t.id));
        afterPost();
        showMessage({ kind: 'success', text: `Posted \u201c${answer}\u201d as your answer.` });
      } catch (err) {
        if (err instanceof SignedOut) return drawSignIn('You were signed out; your answer was posted, but the page could not show it.');
        showMessage({ kind: 'error', text: `Posted, but the page could not refresh (${err.message}). Reload to see it.` });
      }
    });
  }
  // A held bug report's Approve and Reject (SP-287): his own status changes,
  // the same PATCH the Change panel sends, guarded on the status and version
  // the page was drawn with, and each read back. Reject is two writes: the
  // status and the wont-do tag together (one change, so never one without the
  // other), then the note. A write that fails says which, and the page is not
  // redrawn over it; nothing is ever reported as done that did not stick.
  const bugButton = (selector, question, steps, label, tone) => {
    const form = main.querySelector(selector);
    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!await askFirst({ question, button: label, tone })) return;
      const buttons = [...main.querySelectorAll('form.approve-action button, form.reject-action button')];
      for (const b of buttons) b.disabled = true;
      showMessage({ kind: 'info', text: 'Saving…' });
      const fail = (text) => showMessage({ kind: 'error', text });
      let done = 0;
      for (const step of steps) {
        let problem;
        try {
          problem = await step.write();
        } catch (err) {
          if (err instanceof SignedOut) return drawSignIn(`You were signed out; ${step.what} was not saved.`);
          if (err instanceof Refused && err.status === 409) {
            return fail(`Not saved: ${step.what}. This ticket changed since the page was drawn (a loop moved it, or another page saved first), so nothing was overwritten. Reload to see it as it is now.`);
          }
          problem = err.message;
        }
        if (problem) {
          // Before the first write lands nothing has changed, so the buttons come back; after it, the ticket has moved, so only a reload is offered.
          if (!done) for (const b of buttons) b.disabled = false;
          const saved = steps.slice(0, done).map((s) => s.what).join(' and ');
          return fail(`Not saved: ${step.what}: ${problem.replace(/\.$/, '')}.${done ? ` ${saved.replace(/^./, (c) => c.toUpperCase())} did save. Reload to see the ticket as stored.` : ''}`);
        }
        done += 1;
      }
      try {
        await drawAgain(() => drawTicket(t.id));
        afterPost();
        showMessage({ kind: 'success', text: 'Saved.' }, { afterSave: true });
      } catch (err) {
        if (err instanceof SignedOut) return drawSignIn('You were signed out; the change was saved, but the page could not show it.');
        fail(`Saved, but the page could not refresh (${err.message}). Reload to see the ticket as stored.`);
      }
    });
  };
  const patch = (fields) => api('PATCH', `/tickets/${encodeURIComponent(t.id)}`, { ...fields, ifStatus: t.status, ifVersion: t.version });
  bugButton('form.approve-action', approveQuestion(t), [
    { what: 'the move to Requested', write: async () => changeProblem(await patch({ status: 'requested' }), { status: 'requested' }) },
  ], 'Approve', 'go');
  bugButton('form.reject-action', rejectQuestion(t), [
    {
      what: `the move to Live with the ${WONT_DO_TAG} tag`,
      write: async () => changeProblem(await patch({ status: 'live', tags: [...new Set([...t.tags, WONT_DO_TAG])] }), { status: 'live', tags: [WONT_DO_TAG] }),
    },
    {
      what: 'the note saying nothing shipped',
      write: async () => {
        const posted = await api('POST', `/tickets/${encodeURIComponent(t.id)}/comments`, { body: REJECT_COMMENT });
        return posted?.body === REJECT_COMMENT ? '' : 'the tracker did not answer with the note as posted.';
      },
    },
  ], 'Reject', 'danger');
  // Delete: ask first, naming the ticket; on success go to its project's list.
  const deleteForm = main.querySelector('form.delete-action');
  deleteForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!await askFirst({ question: deleteQuestion(t), button: 'Delete', tone: 'danger' })) return;
    const button = deleteForm.querySelector('button');
    button.disabled = true;
    showMessage({ kind: 'info', text: 'Deleting…' });
    try {
      await api('DELETE', `/tickets/${encodeURIComponent(t.id)}`);
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn(`You were signed out; ${t.id} was not deleted.`);
      showMessage({ kind: 'error', text: deleteRefusal(t.id, err) });
      button.disabled = false;
      return;
    }
    history.pushState(null, '', `/list/${encodeURIComponent(t.project)}`);
    await route();
    clearMessageIf('Deleting…');
  });
  const panel = wireEditPanel(t);
  titleStar = wireTitleStar(t, panel);
  // The Add Task box (SP-733) files into this ticket's project and stays on this ticket, with whatever is typed on it.
  const again = (opts) => drawTicket(t.id, null, panel?.typed() ?? null, opts);
  wireAddTask(t.project, again, false, null, t.id);
  wireSuggestSide(t.project, again);
  wireFiledPod();
  if (kept) {
    // No box while his answer is in: nothing typed there to put back.
    const keptBox = main.querySelector('form.add-comment textarea');
    if (keptBox) keptBox.value = kept.reply;
    panel?.restore(kept);
    titleStar?.restore(kept);
  }
  if (said) {
    if (said.message) showMessage(said.message);
    else showMessage({ kind: said.error ? 'error' : 'success', text: said.field ? `${STRIP_FIELDS[said.field] ?? said.field}: ${said.text}.` : said.text }, { afterSave: Boolean(said.field) });
  }
  // Add Comment (SP-291), on a ticket a loop has: posted exactly as typed
  // through the same call as the reply box, the page then drawn again from
  // the server so the comment shown is the one stored. A failed post says so
  // and keeps the words.
  const commentForm = main.querySelector('form.add-comment');
  if (commentForm) {
    const commentBox = commentForm.querySelector('textarea');
    commentForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const button = commentForm.querySelector('button');
      button.disabled = true;
      showMessage({ kind: 'info', text: 'Posting…' });
      try {
        await api('POST', `/tickets/${encodeURIComponent(t.id)}/comments`, { body: commentBox.value });
      } catch (err) {
        if (err instanceof SignedOut) return drawSignIn('You were signed out; your comment was not posted.');
        showMessage({ kind: 'error', text: `Not posted: ${err.message}` });
        button.disabled = false;
        return;
      }
      try {
        await drawAgain(() => drawTicket(t.id));
        main.querySelector('form.add-comment')?.scrollIntoView({ block: 'center' });
        showMessage({ kind: 'success', text: 'Comment posted.' });
      } catch (err) {
        if (err instanceof SignedOut) return drawSignIn('You were signed out; your comment was posted, but the page could not show it.');
        showMessage({ kind: 'error', text: `Posted, but the page could not refresh (${err.message}). Reload to see it.` });
      }
    });
  }
}

/**
 * SP-345: the Change panel's class pickers, by field, with the label their
 * messages use. They write nothing beside themselves: a save reports in the
 * message strip (UI_DOCTRINE 7), through drawTicket's `said`.
 */
const STRIP_FIELDS = Object.freeze({ type: 'Type', startedBy: 'Started By', outcome: 'How It Ended', topics: 'Topics', priority: 'Priority', tags: 'Tags', assignee: 'Assigned To', status: 'Status', name: 'Name', description: 'Description' });

// The title box of the page drawn last; the Change panel asks it what is typed there so a save keeps it.
let titleStar = null;
// The title run for one ticket ({ id, state: 'running' | 'done' | 'failed', titles }), kept outside the page so a redraw (a Priority save, say) shows the run already out instead of asking for another.
let titleRun = null;
// The suggest-titles request still out for one ticket ({ id, done }), whatever became of its run: the tracker refuses a second run for a person while one is under way, so a new run waits for it.
let titleOut = null;

/**
 * The star after the title (SP-775). A click opens a box under the title: a
 * field for his own title (SP-827), there at once and still there when no
 * suggestion comes back, and above it three alternatives from the tracker,
 * with Suggest Again and Keep Current Title. Nothing is renamed until one is
 * clicked or his own is sent: then the
 * existing PATCH sends the name with the version the page was drawn with, the
 * ticket is read back, and the page is drawn again with a line saying so. The
 * list marks itself data-holds-beat so the timed redraw leaves it open.
 */
function wireTitleStar(t, panel) {
  const star = main.querySelector('button.title-star');
  const box = main.querySelector('.title-ideas');
  if (!star || !box) return null;
  // `renaming` holds the run's results from the moment a rename starts (a second Enter or click must not send a second rename).
  let renaming = false;
  const mine = () => (titleRun?.id === t.id ? titleRun : null);
  const running = () => mine()?.state === 'running';
  const close = () => { if (!running()) titleRun = null; box.hidden = true; box.replaceChildren(); box.removeAttribute('data-holds-beat'); star.disabled = false; };
  const line = (text, kind = 'quiet') => {
    const p = document.createElement('p');
    p.className = kind;
    p.setAttribute('role', 'status');
    p.textContent = text;
    return p;
  };
  // One redraw for every outcome, carrying over what is typed on the page as the Change panel's saves do.
  const show = async (said, changed) => {
    // A saved rename is finished: its run and its text are not carried, or the box would reopen. A refused one keeps both.
    const typed = panel?.typed() ?? null;
    if (changed) titleRun = null;
    try {
      await drawAgain(() => drawTicket(t.id, said, typed && changed ? { ...typed, title: null } : typed));
    } catch (err) {
      const fate = changed ? 'the title was changed' : 'the title was not changed';
      if (err instanceof SignedOut) return drawSignIn(`You were signed out; ${fate}, but the page could not show it.`);
      showMessage({ kind: 'error', text: `${changed ? 'Renamed' : 'Not renamed'}, but the page could not refresh (${err.message}). Reload to see the ticket as stored.` });
    }
  };
  const rename = async (title, { own = false } = {}) => {
    if (renaming) return;
    renaming = true;
    for (const b of box.querySelectorAll('button, input')) b.disabled = true;
    showMessage({ kind: 'info', text: 'Renaming…' });
    let saved = false;
    try {
      await api('PATCH', `/tickets/${encodeURIComponent(t.id)}`, { name: title, ifVersion: t.version });
      saved = true;
      const stored = await api('GET', `/tickets/${encodeURIComponent(t.id)}`);
      if (stored?.name !== title) throw new Error('the tracker did not answer with the new title.');
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn(saved ? 'You were signed out; the title was changed, but the page could not show it.' : 'You were signed out; the title was not changed.');
      // The save went through and only the read-back failed: never say "Not renamed".
      if (saved) return show({ text: `Title changed to \u201c${title}\u201d, but it could not be read back (${err.message}). Check the heading.`, error: true }, true);
      // Another save came first: draw the page again so the next pick works.
      if (err instanceof Refused && err.status === 409) return show({ text: `Not renamed: ${MOVED_MESSAGE}${own ? ` Your title was \u201c${title}\u201d.` : ''}`, error: true }, false);
      renaming = false;
      for (const b of box.querySelectorAll('button, input')) b.disabled = false;
      paint();
      // Focus goes back to his own field after a refusal, never to a suggestion.
      if (own) box.querySelector('#title-own')?.focus();
      return showMessage({ kind: 'error', text: `Not renamed: ${err.message}` });
    }
    await show({ text: `Title changed to \u201c${title}\u201d.` }, true);
  };
  // Draw the run's outcome into the open box, if there is one and no rename is under way.
  const paint = (focusFirst = false) => {
    const offers = box.querySelector('.title-offers');
    const again = box.querySelector('button.title-again');
    if (again) again.disabled = renaming || running();
    const latest = mine();
    if (!offers || renaming || !latest) return;
    if (latest.state === 'running') return void offers.replaceChildren(line('Suggesting titles…'));
    if (latest.state === 'failed') return void offers.replaceChildren(line('No suggestions this time. Write your own title, or press Suggest Again.'));
    const { titles } = latest;
    offers.innerHTML = `<ul class="title-choices">${titles.map((title) => `<li><button type="button" class="btn title-idea">${escapeHtml(title)}</button></li>`).join('')}</ul>`;
    const list = offers.querySelector('ul');
    list.querySelectorAll('button.title-idea').forEach((button, at) => button.addEventListener('click', () => rename(titles[at])));
    // Move focus to the first title only when a run has just finished, and only if he has not moved it elsewhere (his own title's field, say) while it was out.
    const active = document.activeElement;
    if (focusFirst && (!active || active === document.body || active === star)) list.querySelector('button')?.focus();
  };
  const ask = async () => {
    if (running()) return paint();
    // `key` is what the titles were asked for: finished titles are reused only for the same name and description.
    const run = { id: t.id, state: 'running', key: `${t.name}\u0000${t.description ?? ''}` };
    titleRun = run;
    paint();
    try {
      // An earlier request for this ticket is still out (a rename closed its run): wait for it, then ask once.
      if (titleOut?.id === t.id) {
        await titleOut.done;
        if (titleRun !== run) return;
      }
      const request = api('POST', `/tickets/${encodeURIComponent(t.id)}/suggest-titles`, {});
      const out = { id: t.id, done: request.then(() => {}, () => {}) };
      titleOut = out;
      out.done.then(() => { if (titleOut === out) titleOut = null; });
      const { titles } = await request;
      run.state = 'done';
      run.titles = titles;
    } catch (err) {
      if (err instanceof SignedOut) {
        // End the run, or the star would stay at "Suggesting titles…" after signing in again.
        if (titleRun === run) titleRun = null;
        return drawSignIn('You were signed out; the title was not changed.');
      }
      run.state = 'failed';
      // Draw into whichever page is current: this one may have been redrawn while the run was out.
      titleStar?.paint();
      if (titleRun === run && titleStar?.isOpen()) showMessage({ kind: 'error', text: err instanceof Refused ? err.message : 'No titles could be suggested this time. Try again.' });
      return;
    }
    titleStar?.paint(true);
  };
  const open = (keep = false) => {
    // A click on the star reuses only a run still out, or titles finished for this same name and description; the redraw after a save (`keep`) shows whatever it had.
    const have = mine();
    if (!keep && have && have.state !== 'running' && !(have.state === 'done' && have.key === `${t.name}\u0000${t.description ?? ''}`)) titleRun = null;
    star.disabled = true;
    box.hidden = false;
    box.setAttribute('data-holds-beat', '');
    box.innerHTML = `<div class="title-offers"></div>
      <form class="title-own"><label for="title-own">Write My Own Title</label><div class="title-own-row"><input id="title-own" type="text" autocomplete="off" required><button type="submit" class="btn btn-save">Use My Title</button></div></form>
      <div class="title-ideas-actions"><button type="button" class="btn title-again">Suggest Again</button><button type="button" class="btn title-keep">Keep Current Title</button></div>`;
    box.querySelector('form.title-own').addEventListener('submit', (event) => {
      event.preventDefault();
      const title = box.querySelector('#title-own').value.trim();
      if (!title) return showMessage({ kind: 'error', text: 'Not renamed: write a title first.' });
      if (title === t.name) return showMessage({ kind: 'info', text: 'That is already the title, so nothing changed.' });
      rename(title, { own: true });
    });
    box.querySelector('button.title-again').addEventListener('click', ask);
    box.querySelector('button.title-keep').addEventListener('click', close);
    // A run already out is waited for and shown; only otherwise start one.
    if (mine()) paint(); else ask();
  };
  star.addEventListener('click', () => open());
  return {
    paint,
    isOpen: () => !box.hidden && box.isConnected,
    // The open box's own-title text and cursor, or null when the box is shut.
    typed() {
      const input = box.hidden ? null : box.querySelector('#title-own');
      if (!input) return null;
      return { text: input.value, start: input.selectionStart, end: input.selectionEnd, focused: document.activeElement === input };
    },
    restore(kept) {
      if (!kept?.title) return;
      open(true);
      const input = box.querySelector('#title-own');
      input.value = kept.title.text;
      if (kept.title.focused) input.focus();
      input.setSelectionRange(kept.title.start ?? kept.title.text.length, kept.title.end ?? kept.title.text.length);
    },
  };
}

/**
 * The Change panel's controls (render.mjs renderEditPanel): selects save on
 * change, tags on add or remove, name and description on Save. Each sends
 * only its own field with `ifVersion: t.version`. One save at a time: the
 * whole panel is held while a save is in flight, so two quick changes never
 * both carry the same version and the second never reads as "has moved". A
 * 409 means a loop moved the ticket: the page says so, draws it again as
 * stored, and does not try again. Any other refusal shows the server's words
 * beside the field and keeps what was typed. Every redraw carries over what
 * is typed elsewhere on the page (the reply box, an open description edit,
 * an unsaved name or tag), so a save never wipes it.
 */
function wireEditPanel(t) {
  const panel = main.querySelector('details.edit');
  if (!panel) return;
  const descForm = panel.querySelector('form.edit-description');
  const editor = descForm.querySelector('.editor');
  const area = descForm.querySelector('textarea');
  const nameBox = panel.querySelector('input#edit-name');
  const tagBox = panel.querySelector('#edit-tag');
  // What is typed and not yet saved, except the field this save sends.
  const typed = (field) => ({
    reply: main.querySelector('form.add-comment textarea')?.value ?? '',
    tag: field === 'tags' ? '' : tagBox.value,
    name: field !== 'name' && nameBox && nameBox.value !== t.name ? nameBox.value : null,
    description: field !== 'description' && !editor.hidden ? area.value : null,
    title: titleStar?.typed() ?? null,
  });
  // Draw the ticket again; if that fails the save already happened (or was
  // refused), so say which, and leave the panel held: it shows an old version.
  const redraw = async (said, kept, outcome) => {
    try {
      await drawAgain(() => drawTicket(t.id, said, kept));
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn(`You were signed out; ${outcome}, but the page could not show it.`);
      showMessage({ kind: 'error', text: `The page could not refresh (${err.message}): ${outcome}. Reload to see the ticket as stored.` });
    }
  };
  let saving = false;
  const save = async (field, value) => {
    if (saving) return;
    saving = true;
    const held = [...panel.querySelectorAll('input, select, textarea, button')].filter((c) => !c.disabled);
    for (const c of held) c.disabled = true;
    showMessage({ kind: 'info', text: `Saving ${(STRIP_FIELDS[field] ?? field).toLowerCase()}…` });
    try {
      await api('PATCH', `/tickets/${encodeURIComponent(t.id)}`, { [field]: value, ifVersion: t.version });
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn(`You were signed out; the ${field} was not saved.`);
      if (err instanceof Refused && err.status === 409) return redraw({ text: MOVED_MESSAGE, error: true }, typed(), `the ${field} was not saved`);
      showMessage({ kind: 'error', text: `Not saved: ${STRIP_FIELDS[field] ?? field}: ${err.message}` });
      for (const c of held) c.disabled = false;
      saving = false;
      return;
    }
    await redraw({ field, text: 'Saved' }, typed(field), `the ${field} was saved`);
  };
  for (const select of panel.querySelectorAll('select[data-field]')) {
    select.addEventListener('change', () => {
      const { field } = select.dataset;
      const value = field === 'assignee' ? (select.value ? Number(select.value) : null) : (select.value || null);
      save(field, value);
    });
  }
  tagBox.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const tag = tagBox.value.trim();
    if (!tag) return;
    if (t.tags.includes(tag)) {
      showMessage({ kind: 'info', text: `${tag} is already a tag.` });
      return;
    }
    save('tags', [...t.tags, tag]);
  });
  for (const button of panel.querySelectorAll('button.remove-tag[data-tag]')) {
    button.addEventListener('click', () => {
      save('tags', t.tags.filter((tag) => tag !== button.dataset.tag));
    });
  }
  // Topics: the whole new list of the project's topic ids, through the same
  // save, reporting in the message strip (UI_DOCTRINE 7).
  const topicIds = (t.topics ?? []).map((tp) => tp.id);
  panel.querySelector('#edit-topic').addEventListener('change', (e) => {
    const id = Number(e.target.value);
    if (!Number.isInteger(id) || !e.target.value) return;
    save('topics', [...topicIds.filter((x) => x !== id), id]);
  });
  for (const button of panel.querySelectorAll('button.remove-topic[data-topic]')) {
    button.addEventListener('click', () => {
      save('topics', topicIds.filter((x) => x !== Number(button.dataset.topic)));
    });
  }
  const nameForm = panel.querySelector('form.edit-name');
  nameForm.addEventListener('submit', (e) => {
    e.preventDefault();
    // Exactly as typed, the same rule as the reply box.
    if (nameBox) save('name', nameBox.value);
  });
  const shown = main.querySelector('section.description');
  const openEditor = () => {
    editor.hidden = false;
    shown.hidden = true;
  };
  descForm.querySelector('.edit-open').addEventListener('click', () => {
    openEditor();
    area.focus();
  });
  descForm.querySelector('.edit-cancel').addEventListener('click', () => {
    area.value = t.description ?? '';
    editor.hidden = true;
    shown.hidden = false;
  });
  descForm.addEventListener('submit', (e) => {
    e.preventDefault();
    save('description', area.value);
  });
  // Files (SP-373): each picked file goes up on its own, the same way as the
  // Add Task box, so one that fails is named and the rest still go up. The
  // outcome goes to the message strip (UI_DOCTRINE 7) after the page is drawn
  // again, so the new files show under Attachments; nothing failed is ever
  // reported as uploaded.
  // The picker sits in the left column now (SP-593), outside the panel.
  const fileBox = main.querySelector('#edit-files');
  const uploadBox = main.querySelector('.upload-files');
  main.querySelector('.edit-upload').addEventListener('click', async () => {
    if (saving) return;
    const files = [...(fileBox.files ?? [])];
    if (!files.length) return showMessage({ kind: 'error', text: 'Pick a file first: nothing was uploaded.' });
    const twice = duplicateUploads(files, t.attachments);
    if (twice.length && !await askFirst({ button: 'Upload Again', tone: 'choice', question: `${twice.join(', ')} ${twice.length === 1 ? 'is' : 'are'} already on this ticket. Upload ${twice.length === 1 ? 'it' : 'them'} again?` })) return;
    saving = true;
    const held = [...panel.querySelectorAll('input, select, textarea, button'), ...uploadBox.querySelectorAll('input, button')].filter((c) => !c.disabled);
    for (const c of held) c.disabled = true;
    const { message, signedOut, uploaded } = await uploadEach(files, (file) => uploadFile(t.id, file), {
      max: MAX_FILE,
      isSignedOut: (err) => err instanceof SignedOut,
      onEach: (file) => showMessage({ kind: 'info', text: `Uploading ${file.name}…` }),
    });
    if (signedOut) return drawSignIn(`You were signed out. ${message.text}`);
    if (uploaded.length) {
      message.text += ' It is now listed under Attachments.';
      fileBox.value = '';
    }
    try {
      await drawAgain(() => drawTicket(t.id, { message }, typed('files')));
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn(`You were signed out; ${message.text} The page could not show it.`);
      showMessage({ kind: 'error', text: `${message.text} The page could not refresh (${err.message}): reload to see the ticket as stored.` });
    }
  });
  return {
    typed,
    // Put back what `typed` kept from the page before this redraw.
    restore(kept) {
      tagBox.value = kept.tag;
      if (kept.name != null && nameBox) nameBox.value = kept.name;
      if (kept.description != null) {
        area.value = kept.description;
        openEditor();
      }
    },
  };
}
