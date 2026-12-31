/**
 * The Reporting page (/reporting): a project's figures over a chosen range, its merge conflicts and growth.
 *
 * Part of Dane's page: app.mjs is the entry the page loads, holds what
 * every page shares (signing in, the API call, the header, routing and the
 * message strip) and imports this file. Moved out of app.mjs unchanged
 * (Spirality SP-352), so a ticket that changes one page no longer edits the
 * same file as a ticket that changes another.
 */
import { escapeHtml, stageLooks, renderProjectPicker, renderFilterBar, INFO_ICON } from './render.mjs';
import { REPORTS_SHOWN, reportHref } from './render-docs.mjs';
import { askFirst, keepHeld } from './page-dialog.mjs';
import { keptFilters, keepFilters, api, setTitle, main, me, Refused, onReporting, LeftReporting, SignedOut, drawSignIn, showError, showMessage, putTrail, when, statusName } from './app.mjs';

/**
 * A duration in ms in plain words: under an hour, whole hours up to two
 * days, then days to one decimal place.
 */
export function spanOf(ms) {
  const hours = ms / 3_600_000;
  if (hours < 1) return 'under an hour';
  if (hours < 48) return `${Math.round(hours)} hour${Math.round(hours) === 1 ? '' : 's'}`;
  return `${(hours / 24).toFixed(1)} days`;
}

/**
 * The Reporting page: a project's figures for ONE timeframe, picked at the
 * top (SP-496): a Timeframe dropdown (Last 7 Days, Last 30 Days, Last
 * Quarter, All Time, Custom Range) beside the Start Date and End Date
 * pickers, Last 30 Days on arrival. A preset fills the dates (All Time empties
 * them); changing a date switches the dropdown to Custom Range, and the dates
 * picked are the ones asked for. The figures come from the `custom` part of the server's answer (the picked dates, or `all`
 * for All Time): Task Productivity (the Key Performance Indicators pod, with the
 * Tasks by Day chart beside it), By Type, Efficiency, Who Started the Finished Tasks, Closed
 * Without Finishing, Suggestions (SP-568), Human Hours of Work Done, Time to Finish, Sent Back,
 * Waiting on You and Where the Time Goes with the tasks that took the most
 * time. Any change to the timeframe, the project or Type asks the server
 * again and redraws the page, keeping the others. A range the server would
 * refuse (a date missing, start after end, over two years) shows its message
 * and leaves the figures empty. It opens on All Projects every time, never on
 * the project the other pages remember (SP-573). Every figure is worked out by the server
 * (pageData.mjs reportsOf); the page only draws them. A stage wears its
 * Settings colour as properties, never as markup. Merge Conflicts (SP-295,
 * conflictSection) is all time, by the pipeline settings in force, and Open
 * Now is right now; neither follows the timeframe.
 *
 * How each section is counted is said in its own popup (SECTION_INFO,
 * SP-557), opened by the "i" button beside the section's heading
 * (sectionHead); on the page a section keeps only its heading, that button
 * and its figures, with the lines that change with the data (counts, Show All
 * buttons, empty-table lines).
 *
 * A side panel holds Weekly Reports (weeklySection), with its own Project picker.
 *
 * The six small reports (By Type, Efficiency, Who Started, Human Hours,
 * Where the Time Goes and Open Now) are cards in a grid at the top of the
 * left column; a report with only one row of figures is a Metric and Value table.
 *
 * The three long lists under the grid (Outcomes, Tasks with the Most Time and
 * Merge Conflicts) are drawn shut to a summary, each with its own Show All
 * button (foldButton); every redraw starts them shut.
 *
 * By type (SP-347): a Type picker beside the project (`type`, '' for every
 * type) asks the server again for that type's figures; By Type,
 * Efficiency (Live Within a Day, Never Needed Your Answer, Tasks Sent Back and
 * the Sent Back table, SP-828) and the merge conflicts are always over every
 * type; the type-scope line says so when one is picked. Who Started counts the finished tasks by who started
 * them, and Closed Without Finishing the ones that ended Won't Do,
 * Duplicate or Test, which no other figure counts as finished. The types,
 * starters and endings, with their labels, come from the server's answer.
 */
let drawn = 0;
/** How many times the page has been asked for, by route() or a filter pick. */
export const reportingAsks = () => drawn;
/** What the Weekly Reports panel's picker says, kept while the page redraws itself; null until it is first drawn. */
let weeklyPick = null;
/** Which Task Productivity switches Dane turned off (`started`, `finished`), kept so a filter change or a trip to another page does not turn them back on; a reload starts afresh. */
const chartOff = {};
/** Where Reporting keeps its Type and Timeframe in the browser (SP-738), and the choices held now (so a redraw keeps them when storage is off). */
const REPORT_FILTERS_KEY = 'tracker-reporting-filters';
let reportChosen = null;
/** How often the video button asks the server while a film is being made. */
const FILM_POLL_MS = 3000;

/**
 * The Type and the timeframe kept in the browser, as `{ range, type }` for a
 * fresh draw. A preset timeframe is worked out again from today (Last 7 Days
 * means the 7 whole days to yesterday, not the days it was picked on); a custom range
 * keeps its two days, one that is not a day being left empty; anything not
 * recognised is the page's usual Last 30 Days, every type.
 */
function keptReportChoices(kept, today = new Date()) {
  const k = kept && typeof kept === 'object' ? kept : {};
  const type = typeof k.type === 'string' ? k.type : '';
  if (k.preset === 'custom') {
    const day = (v) => (localDay(v, 0, 0, 0, 0) ? v : '');
    return { range: { preset: 'custom', from: day(k.from), to: day(k.to) }, type };
  }
  const preset = TIMEFRAMES.some((t) => t.key === k.preset) ? k.preset : 'month';
  return { range: timeframeOf(preset, today), type };
}

/** How many annotations each date has, `Map` of 'YYYY-MM-DD' to a count, from the server's list (null when unread). */
function marksOf(list) {
  const marks = new Map();
  for (const n of list ?? []) marks.set(n.date, (marks.get(n.date) ?? 0) + 1);
  return marks;
}

/** A time in Mountain time, with the zone named: "Dec 14, 3:05 PM MST". */
const mountainTime = (iso) => new Date(iso).toLocaleString('en-US', {
  timeZone: 'America/Denver', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});

/**
 * The Tasks by Day dialog's two columns for one bar: the day's annotations
 * and the form on the left, the tasks the bar counts on the right.
 * `tasks` are the day's `{ id, name, type, status, project }`, `notes` the
 * annotations on that date (`{ id, project, projectName, body, author,
 * authorName, at }`), `types` the Reporting types (`{ key, label }`),
 * `names` a project slug's name, `everyProject` true when the chart is All
 * Projects, `may(note)` whether the reader may delete one, `canWrite`
 * whether the form shows. Every typed or stored word is escaped.
 */
export function dayDialogBody({ tasks, notes, types, names, everyProject, may, canWrite, notesRead = true }) {
  const typeName = (k) => types.find((t) => t.key === k)?.label ?? String(k ?? '');
  const rows = tasks.map((t) => `<tr><td class="name"><a href="/t/${encodeURIComponent(t.id)}">${escapeHtml(t.id)}</a></td><td class="name">${escapeHtml(t.name)}</td><td>${escapeHtml(typeName(t.type))}</td><td>${escapeHtml(statusName(t.status))}</td>${everyProject ? `<td>${escapeHtml(names.get(t.project) ?? t.project)}</td>` : ''}</tr>`).join('');
  const list = tasks.length
    ? `<div class="day-task-list"><div class="table-wrap"><table class="counts day-tasks"><thead><tr><th>ID</th><th>Name</th><th>Type</th><th>Status</th>${everyProject ? '<th>Project</th>' : ''}</tr></thead><tbody>${rows}</tbody></table></div></div>`
    : '<p class="quiet">No tasks in this bar.</p>';
  const done = notes.map((n) => `<li data-annotation="${Number(n.id)}"><p class="day-note-text">${escapeHtml(n.body)}</p><p class="quiet day-note-by">${escapeHtml(n.authorName || 'Someone')}, ${escapeHtml(mountainTime(n.at))}${everyProject ? ` · ${escapeHtml(n.project == null ? 'All Projects' : (n.projectName ?? n.project))}` : ''}${may(n) ? ' <button type="button" class="btn btn-sm day-note-delete">Delete</button>' : ''}</p></li>`).join('');
  const saved = !notesRead
    ? '<p class="quiet">The annotations could not be read.</p>'
    : notes.length ? `<ul class="day-notes">${done}</ul>` : '<p class="quiet">No annotations on this day yet.</p>';
  const form = canWrite
    ? `<form class="day-note-form"><label for="day-note-text">Annotation</label><textarea id="day-note-text" name="annotation" rows="4" maxlength="2000" required></textarea><div class="row"><button type="submit" class="btn">Add Annotation</button></div></form>`
    : '';
  return `<div class="day-columns"><section class="day-left"><h3>Annotations</h3>${form}<p class="day-note-result" role="status"></p>${saved}</section><section class="day-right"><h3>Tasks</h3>${list}</section></div>`;
}

export async function drawReporting(chosen, range = timeframeOf('month'), type = '') {
  const mine = ++drawn;
  // Each read has a time limit. Once a newer ask or another page has taken this one's place, it ends without a word, however late its answer.
  const stillMine = () => mine === drawn && onReporting();
  const read = (path) => api('GET', path, undefined, { limited: true }).then(
    (answer) => { if (!stillMine()) throw new LeftReporting(); return answer; },
    (err) => { throw stillMine() ? err : new LeftReporting(); },
  );
  // Arriving on the page (no project handed in) starts the Weekly Reports panel afresh, with the Type and timeframe last kept.
  if (chosen === undefined) {
    weeklyPick = null;
    ({ range, type } = keptReportChoices(reportChosen ?? keptFilters(REPORT_FILTERS_KEY)));
  }
  const { projects, canEditMembers = false } = await read('/projects');
  // Arriving or reloading is always All Projects, whatever the other pages remember (SP-573).
  const slug = chosen ?? '';
  // A kept Type the server no longer knows (it refuses it, 400) falls back to Any instead of failing the page. No answer is not a refusal: it keeps the Type and is told.
  const r = await read(reportsPath(slug, range, type)).catch((err) => {
    if (!(err instanceof Refused && err.status === 400) || chosen !== undefined || !type) throw err;
    type = '';
    return read(reportsPath(slug, range, type));
  });
  if (mine !== drawn) return;
  reportChosen = { type: r.type ?? '', preset: range.preset, from: range.from, to: range.to };
  keepFilters(REPORT_FILTERS_KEY, reportChosen);
  // What the system costs each month; null when it cannot be read, and the tiles then use the old $100.
  const costs = await read('/monthly-costs').catch((err) => { keepHeld(err); if (err instanceof SignedOut || err instanceof LeftReporting) throw err; return null; });
  if (mine !== drawn) return;
  // The Tasks by Day annotations for this project (every one the reader may see on All Projects); null when they could not be read.
  const annotationRead = await read(`/day-annotations${slug ? `?project=${encodeURIComponent(slug)}` : ''}`)
    .then((x) => ({ list: x.annotations, may: x.canAnnotate === true }), (err) => { keepHeld(err); if (err instanceof SignedOut || err instanceof LeftReporting) throw err; return null; });
  if (mine !== drawn) return;
  setTitle('Reporting · Tracker');
  // The one timeframe's figures; null on a range that could not be asked for, so every cell is left empty.
  const f = r.custom ?? null;
  const problem = range.preset === 'all' ? null : rangeProblem(range);
  const cell = (draw) => `<td class="count">${f ? draw(f) : ''}</td>`;
  const quiet = (text) => `<span class="quiet">${text}</span>`;
  const table = (cls, headers, rows) => `<div class="table-wrap"><table class="counts report ${cls}"><thead><tr>${headers.map((h, i) => `<th${i === 0 && cls.includes('named') ? '' : ' class="count"'}>${h}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
  // A one-row report in a card is a two-column table, Metric and Value (SP-743): [label, what to draw from the timeframe's figures].
  const figures = (cls, pairs) => table(`${cls} named`, ['Metric', 'Value'], pairs.map(([label, draw]) => `<tr><td class="name">${label}</td><td class="count">${f ? draw(f) : ''}</td></tr>`).join(''));
  const noneFinished = none('none finished in this timeframe');
  const hoursOf = (n) => `${Number(n)} hour${Number(n) === 1 ? '' : 's'}`;
  // A figure with commas for the thousands; decimals stay as they are (SP-558).
  const commas = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 20 });
  // Where the Time Goes (SP-220): the four buckets for the timeframe, then the tasks with the most time in it.
  const BUCKET_LABELS = [['working', 'Working'], ['lane', 'Waiting for a Lane'], ['operator', 'Waiting on You'], ['broken', 'Broken']];
  const bucketSpan = (ms) => (Number(ms) > 0 ? spanOf(Number(ms)) : 'none');
  const splitFigures = BUCKET_LABELS.map(([key, label]) => [label, (x) => {
    const t = x.timeSplit;
    if (!t.total) return none('none in this timeframe');
    const b = t.buckets[key];
    return `${escapeHtml(bucketSpan(b.ms))} (${Math.round(Number(b.share) * 100)}%)`;
  }]);
  const splitTickets = () => {
    const t = f?.timeSplit;
    if (!t || !t.tickets.length) return '<p class="quiet">No task was open in this timeframe.</p>';
    const rows = t.tickets.map((x) => `<tr class="fold-more"><td><a href="/t/${encodeURIComponent(x.id)}">${escapeHtml(x.id)}</a></td><td class="name task" title="${escapeHtml(x.name)}">${escapeHtml(x.name)}</td><td class="count">${escapeHtml(bucketSpan(x.total))}</td>${BUCKET_LABELS.map(([key]) => `<td class="count">${escapeHtml(bucketSpan(x[key]))}</td>`).join('')}</tr>`).join('');
    const totals = `<tr class="total"><td>Totals</td><td class="name">${t.tickets.length} task${t.tickets.length === 1 ? '' : 's'}</td>${['total', ...BUCKET_LABELS.map(([key]) => key)].map((key) => `<td class="count">${escapeHtml(bucketSpan(t.tickets.reduce((n, x) => n + Number(x[key]), 0)))}</td>`).join('')}</tr>`;
    return `${foldButton()}<div class="table-wrap"><table class="counts report time-split-tickets"><thead><tr><th>Task</th><th>Name</th><th class="count">Total</th>${BUCKET_LABELS.map(([, label]) => `<th class="count">${label}</th>`).join('')}</tr></thead><tbody>${totals}${rows}</tbody></table></div>`;
  };
  const conflictsHtml = conflictSection(r.conflicts);
  // By type (SP-347): one row per type, finished in the timeframe and its share of everything finished, over every type.
  const typedTotal = f ? r.types.reduce((n, k) => n + Number(f.byType[k.key].finished), 0) : 0;
  const share = (n) => (typedTotal ? `${Math.round((n / typedTotal) * 100)}%` : noneFinished);
  const typeRows = r.types.map((k) => `<tr><td class="name">${escapeHtml(k.label)}</td>${cell((x) => Number(x.byType[k.key].finished))}${cell((x) => share(Number(x.byType[k.key].finished)))}</tr>`).join('');
  // Efficiency (SP-828): every percent has one decimal; the figure in brackets compares with the stretch of the same length just before, and is left out when there is none.
  const percent = (share) => (Math.round(Number(share) * 1000) / 10).toFixed(1);
  const against = (fig) => {
    if (fig.previous == null) return '';
    const now = Number(percent(fig.share));
    const before = Number(percent(fig.previous));
    return ` (${now === before ? 'same as before' : `${now > before ? 'up' : 'down'} from ${percent(fig.previous)}%`})`;
  };
  const liveInDay = (x) => {
    const fig = x.efficiency.liveWithinDay;
    if (!x.efficiency.tasksFinished) return noneFinished;
    return fig.share == null ? none('none were queued in this timeframe') : `${percent(fig.share)}%${against(fig)}`;
  };
  const noAnswer = (x) => {
    const fig = x.efficiency.noAnswer;
    return fig.share == null ? noneFinished : `${percent(fig.share)}%${against(fig)}`;
  };
  const sentBackShare = (x) => {
    const fig = x.efficiency.sentBack;
    return fig.share == null ? noneFinished : `${percent(fig.share)}% (${commas(fig.count)} of ${commas(fig.of)})`;
  };
  const sentBackRows = f && f.efficiency.tasksFinished ? f.efficiency.sentBackTimes.map((row) => `<tr><td class="name">${escapeHtml(row.label)}</td><td class="count">${commas(row.tasks)}</td><td class="count">${percent(row.share)}%</td></tr>`).join('') : '';
  const sentBackTable = sentBackRows ? table('sent-back-times named', ['Sent Back', 'Tasks', 'Percent'], sentBackRows) : '';
  const countRows = (rows, key) => rows.map((k) => `<tr><td class="name">${escapeHtml(k.label)}</td>${cell((x) => Number(x[key][k.key]))}</tr>`).join('');
  const hoursFigures = [
    ['Total', (x) => (x.humanHours.estimated ? escapeHtml(hoursOf(x.humanHours.hours)) : none('no estimates yet in this timeframe'))],
    ['Estimated', (x) => (x.humanHours.finished ? `${Number(x.humanHours.estimated)} of ${Number(x.humanHours.finished)}` : noneFinished)],
    ['Per Day', (x) => (x.humanHours.estimated ? `<span title="about ${Number(x.humanHours.perDay)} human hour${Number(x.humanHours.perDay) === 1 ? '' : 's'} a day">${Number(x.humanHours.perDay)} h/day</span>` : none('no estimates yet in this timeframe'))],
    ['Per Task', (x) => (x.humanHours.estimated ? `${(Math.round((Number(x.humanHours.hours) / Number(x.humanHours.estimated)) * 10) / 10).toFixed(1)} h/task` : none('no estimates yet in this timeframe'))],
  ];
  // Key Performance Indicators (SP-517): four headline figures for the timeframe picked, as four tiles in one row.
  const kpiFigures = f ? [
    ['Tasks<br>Completed', commas(f.finished)],
    ['Features<br>Completed', commas(f.byType.feature.finished)],
    ['Human Hours', f.humanHours.estimated ? commas(Math.round(Number(f.humanHours.hours))) : quiet('no estimates yet')],
    ['FT Coders', f.humanHours.estimated ? commas(Math.round((Number(f.humanHours.hours) / (Number(f.humanHours.days) * 5 / 7) / 8) * 10) / 10) : quiet('no estimates yet')],
  ] : [];
  // The second row (SP-556): three figures worked out from the four above, each sitting in the gap between the two it comes from. A divide by zero is a quiet note, never NaN or Infinity.
  const kpiDerived = f ? [
    ['% Features', r.type ? quiet('every type only') : f.finished > 0 ? `${Math.round((Number(f.byType.feature.finished) / Number(f.finished)) * 100)}%` : quiet('no task finished')],
    ['Human Hours / Feature', r.type ? quiet('every type only') : !f.byType.feature.finished ? quiet('no feature finished') : (f.humanHours.estimated ? commas(Math.round((Number(f.humanHours.hours) / Number(f.byType.feature.finished)) * 10) / 10) : quiet('no estimates yet'))],
    ['Weekly Hours / FT Coder', commas(WEEKLY_CODER_HOURS)],
  ] : [];
  const kpiKeys = ['tasks', 'features', 'hours', 'coders', 'featurePct', 'hoursPerFeature', 'weekHours', 'monthlyCost', 'costPerHour'];
  // The third row: the cost of running the system, each tile sitting in a gap of the second row. Cost / Hour is per day on both sides; no hours is a quiet note, never NaN or Infinity.
  const kpiCost = f ? [
    ['Monthly Cost', costTiles(f, costs, r.type)[0]],
    ['Cost / Hour', costTiles(f, costs, r.type)[1]],
  ] : [];
  const kpiTile = ([label, figure], i, extra = '') => `<div class="kpi${extra}"><dt><button type="button" class="kpi-open" data-kpi="${kpiKeys[i]}" aria-haspopup="dialog">${label}</button>${kpiKeys[i] === 'hours' ? HOURS_METHOD_INFO : ''}</dt><dd>${figure}</dd></div>`;
  const kpiPod = `<section class="kpi-pod">${sectionHead(3, 'Key Performance Indicators')}<dl class="kpi-grid">${kpiFigures.map((x, i) => kpiTile(x, i)).join('')}${kpiDerived.map((x, i) => kpiTile(x, i + 4, ' kpi-derived')).join('')}${kpiCost.map((x, i) => kpiTile(x, i + 7, ' kpi-cost')).join('')}</dl><dialog class="kpi-details kpi-figure-details" aria-labelledby="kpi-details-title"><button type="button" class="close" aria-label="Close">×</button><h2 id="kpi-details-title"></h2><div class="kpi-details-body"></div><div class="row"><button type="button" class="btn">Close</button></div></dialog></section>`;
  // The video button is an admin's: the server refuses everyone else, and the page does not draw it for them.
  const canFilm = me?.kind === 'human' && canEditMembers === true;
  const typePicked = r.types.find((k) => k.key === r.type);
  const scopeNote = typePicked ? `<p class="type-scope">Showing ${escapeHtml(typePicked.label)} tasks only, except By Type, Efficiency, Suggestions and Merge Conflicts, which count every type.</p>` : '';
  const open = r.open.map((s) => `<tr data-stage="${escapeHtml(s.status)}"><td class="status">${escapeHtml(s.status)}</td><td class="count">${Number(s.count)}</td></tr>`).join('');
  // The chart names its days from the first day's date: the Start Date picked, or, for All Time, the Mountain-time day the answer's days begin on.
  const chartFrom = f && range.preset === 'all' ? new Date(f.from).toLocaleDateString('en-CA', { timeZone: 'America/Denver' }) : range.from;
  const frames = TIMEFRAMES.map((t) => `<option value="${t.key}"${t.key === range.preset ? ' selected' : ''}>${t.label}</option>`).join('');
  main.innerHTML = `
    <div class="report-head"><div class="report-title"><h1>Reporting</h1></div>
    <div class="report-bar"><form class="report-scope">${renderFilterBar({
    project: renderProjectPicker(projects, r.project, { all: true }),
    pickers: [
      `<label class="type-picker">Type: <select id="report-type"><option value="">Any</option>${r.types.map((k) => `<option value="${escapeHtml(k.key)}"${k.key === r.type ? ' selected' : ''}>${escapeHtml(k.label)}</option>`).join('')}</select></label>`,
      `<label class="timeframe-picker">Timeframe: <select id="report-timeframe">${frames}</select></label>`,
      `<label class="date-picker">Start Date: <input type="date" id="report-from" value="${escapeHtml(range.from)}"></label>`,
      `<label class="date-picker">End Date: <input type="date" id="report-to" value="${escapeHtml(range.to)}"></label>`,
    ],
  })}</form>${canFilm ? filmButtonHtml() : ''}</div></div>
    ${canFilm ? filmPlayerHtml() : ''}
    ${scopeNote}
    <p class="quiet custom-range-note"${problem ? '' : ' hidden'}>${escapeHtml(problem ?? '')}</p>
    <h2>Task Productivity</h2>
    <div class="productivity-row">
      ${kpiPod}
      <figure class="productivity-chart"${f ? '' : ' hidden'}>${f ? productivityChart(f.days, chartFrom, chartOff, marksOf(annotationRead?.list)) : ''}</figure>
    </div>
    <dialog class="kpi-details day-details" aria-labelledby="day-details-title"><button type="button" class="close" aria-label="Close">×</button><h2 id="day-details-title"></h2><div class="day-details-body"></div></dialog>
    <div class="reporting-columns">
    <div class="reporting-main">
    <div class="report-cards">
    <section class="report-card tile-type">
    ${sectionHead(2, 'By Type')}
    ${table('by-type named', ['Type', 'Finished', 'Percent'], typeRows)}
    </section>
    <section class="report-card tile-efficiency">
    ${sectionHead(2, 'Efficiency')}
    ${figures('efficiency', [['Live Within a Day', liveInDay], ['Never Needed Your Answer', noAnswer], ['Tasks Sent Back', sentBackShare]])}
    ${sentBackTable}
    </section>
    <section class="report-card tile-started">
    ${sectionHead(2, 'Who Started')}
    ${table('started-by named', ['Started By', 'Tasks'], countRows(r.starters, 'startedBy'))}
    </section>
    <section class="report-card tile-hours">
    ${sectionHead(2, 'Human Hours')}
    ${figures('human-hours', hoursFigures)}
    </section>
    <section class="report-card tile-time">
    ${sectionHead(2, 'Where the Time Goes')}
    ${figures('time-split', splitFigures)}
    </section>
    <section class="report-card tile-open">
    ${sectionHead(2, 'Open Now')}
    <div class="table-wrap"><table class="counts stages"><thead><tr><th>Stage</th><th class="count">Tasks</th></tr></thead><tbody>${open}</tbody></table></div>
    <p class="waiting-now">Waiting on you right now: <strong>${Number(r.waitingNow)}</strong> task${Number(r.waitingNow) === 1 ? '' : 's'} in Needs your input or Ready to launch.</p>
    </section>
    </div>
    ${outcomesHtml(f?.outcomes, r.endings)}
    ${suggestionsHtml(f?.suggestions)}
    ${sectionHead(2, 'Tasks with the Most Time')}
    <div class="time-split-list report-fold collapsed">${splitTickets()}</div>
    ${conflictsHtml}
    <p class="quiet">Also here: <a href="/reporting/usage">API Usage</a>, the tokens each Claude run spent, by model and ticket.</p>
    </div>
    <aside class="reporting-aside">${weeklySection(projects, weeklyPick ??= { project: '' })}</aside>
    </div>
    `;
  const looks = stageLooks({ stages: r.open });
  for (const el of main.querySelectorAll('[data-stage]')) {
    const look = looks[el.dataset.stage];
    if (!look) continue;
    el.classList.add('coloured');
    el.style.setProperty('--stage-border', look.border);
    el.style.setProperty('--stage-tint', look.tint);
    el.style.setProperty('--stage-text', look.text);
  }
  // Any change asks the server again and redraws the page, keeping the others; the newest ask wins (`drawn`).
  const timeframePicker = main.querySelector('#report-timeframe');
  const fromPicker = main.querySelector('#report-from');
  const toPicker = main.querySelector('#report-to');
  const redraw = (project, picked, kind) => {
    // The old chart takes no clicks while the new figures load: a dialog opened on it would be wiped by the redraw.
    const old = main.querySelector('.productivity-chart');
    old?.setAttribute('inert', '');
    drawReporting(project, picked, kind).catch((err) => { if (err instanceof LeftReporting) return undefined; old?.removeAttribute('inert'); return err instanceof SignedOut ? drawSignIn() : showError(err); });
  };
  const picked = () => ({ preset: timeframePicker.value, from: fromPicker.value, to: toPicker.value });
  timeframePicker.addEventListener('change', () => {
    redraw(r.project ?? '', timeframePicker.value === 'custom' ? picked() : timeframeOf(timeframePicker.value), r.type ?? '');
  });
  for (const picker of [fromPicker, toPicker]) {
    picker.addEventListener('change', () => redraw(r.project ?? '', { ...picked(), preset: 'custom' }, r.type ?? ''));
  }
  main.querySelector('.report-scope .project-picker select').addEventListener('change', (e) => redraw(e.target.value, picked(), r.type ?? ''));
  wireKpiPopups(main.querySelector('.kpi-pod'), f, range, r.type, costs, me?.kind === 'human' && canEditMembers === true);
  wireSectionInfo(main);
  wireWeekly(main.querySelector('.weekly-reports'));
  if (canFilm) {
    wireFilm(main, {
      current: filmFiltersOf({ project: r.project, type: r.type, range }),
      problem,
      name: (f) => filmName(f, new Map(projects.map((x) => [x.slug, x.name])), r.types),
      isCurrent: stillMine,
    });
  }
  const chart = main.querySelector('.productivity-chart');
  if (f && chart) {
    const off = chartOff;
    let annotations = annotationRead?.list ?? [];
    const drawChart = () => { chart.innerHTML = productivityChart(f.days, chartFrom, off, marksOf(annotations)); };
    chart.addEventListener('click', (e) => {
      const button = e.target.closest?.('button[data-series]');
      if (button) {
        const kind = button.dataset.series === 'created' ? 'started' : button.dataset.series;
        off[kind] = !off[kind];
        drawChart();
        chart.querySelector(`button[data-series="${kind === 'started' ? 'created' : kind}"]`)?.focus();
        return;
      }
      const mark = e.target.closest?.('.day-mark');
      if (mark) return openMark(Number(mark.dataset.day));
      const bar = e.target.closest?.('.bar-hit');
      if (bar) openDay(Number(bar.dataset.day), bar.dataset.series === 'created' ? 'started' : bar.dataset.series);
    });
    chart.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const mark = e.target.closest?.('.day-mark');
      if (mark) { e.preventDefault(); return openMark(Number(mark.dataset.day)); }
      const bar = e.target.closest?.('.bar-hit');
      if (!bar) return;
      e.preventDefault();
      openDay(Number(bar.dataset.day), bar.dataset.series === 'created' ? 'started' : bar.dataset.series);
    });
    const dialog = main.querySelector('dialog.day-details');
    const names = new Map(projects.map((p) => [p.slug, p.name]));
    // The server says whether this reader may annotate the picked project; a failed read shows no form.
    const canWrite = me?.kind === 'human' && annotationRead?.may === true;
    let shown = null;
    // Whether the dialog was opened from a mark (focus returns there) and whether a save or delete waits on the server.
    let fromMark = false;
    let busy = false;
    // Which opening of the dialog is showing; a reply that belongs to an earlier one never touches the one on screen.
    let opening = 0;
    // A held Escape is stopped on the document, so it is heard even if the focus has left the dialog.
    const holdEscape = (e) => { if (e.key === 'Escape') e.preventDefault(); };
    // While busy the box is read-only and every button that changes things does nothing, so no reply meets a changed dialog.
    // The buttons use aria-disabled, not disabled: a disabled button drops the keyboard focus out of the dialog.
    const setBusy = (on) => {
      busy = on;
      document.removeEventListener('keydown', holdEscape, true);
      if (on) document.addEventListener('keydown', holdEscape, true);
      const body = dialog.querySelector('.day-details-body');
      const box = body.querySelector('#day-note-text');
      if (box) box.readOnly = on;
      for (const b of body.querySelectorAll('.day-note-form button[type="submit"], .day-note-delete')) b.setAttribute('aria-disabled', String(on));
    };
    // A failure is said on the dialog's own line; with no dialog to say it, the page's message strip carries it, with any unsaved text.
    const say = (text, kept = '', mine = opening) => {
      const line = mine === opening && dialog.isConnected && dialog.open ? dialog.querySelector('.day-note-result') : null;
      if (line) line.textContent = text;
      else showMessage({ kind: 'error', text: kept ? `${text} Your text was: ${kept}` : text });
    };
    /** Draw the dialog's two columns for the bar shown, keeping any typed text. */
    const fill = (typed = '') => {
      const { i, kind } = shown;
      const date = dateKey(chartFrom, i);
      const notes = annotations.filter((n) => n.date === date);
      const body = dialog.querySelector('.day-details-body');
      body.innerHTML = dayDialogBody({
        tasks: f.days[i].tasks?.[kind] ?? [], notes, types: r.types, names, everyProject: !slug,
        may: (n) => me?.kind === 'human' && (n.author === me.id || canEditMembers === true), canWrite, notesRead: annotationRead !== null,
      });
      const box = body.querySelector('#day-note-text');
      if (box) box.value = typed;
      for (const del of body.querySelectorAll('.day-note-delete')) {
        del.addEventListener('click', async () => {
          if (busy) return;
          const id = Number(del.closest('li').dataset.annotation);
          if (!(await askFirst({ question: 'Delete this annotation?', button: 'Delete', tone: 'danger' }))) return;
          if (busy) return;
          const mine = opening;
          setBusy(true);
          let failed = null;
          try {
            await api('DELETE', `/day-annotations/${id}`);
          } catch (err) {
            failed = err;
          }
          if (failed instanceof SignedOut) { setBusy(false); return drawSignIn(); }
          if (!failed) {
            annotations = annotations.filter((n) => n.id !== id);
            drawChart();
          }
          const typed = body.querySelector('#day-note-text')?.value ?? '';
          const open = mine === opening && dialog.isConnected && dialog.open && shown;
          setBusy(false);
          if (open) fill(typed);
          if (failed) say(`Not deleted: ${failed.message}`, '', mine);
        });
      }
      body.querySelector('form.day-note-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (busy) return;
        const text = body.querySelector('#day-note-text').value;
        const mine = opening;
        setBusy(true);
        say('Saving…');
        let failed = null;
        try {
          const saved = await api('POST', '/day-annotations', { project: slug || null, date, body: text });
          annotations = [...annotations, saved.annotation];
        } catch (err) {
          failed = err;
        }
        if (failed instanceof SignedOut) { setBusy(false); return drawSignIn(); }
        const here = mine === opening && dialog.isConnected && dialog.open;
        setBusy(false);
        if (failed) return say(`Not saved: ${failed.message}`, here ? '' : text, mine);
        drawChart();
        if (!here || !shown) return;
        fill('');
        say('Saved.');
      });
    };
    // A mark opens its day on whichever bar is showing, so it works when the Type or series buttons hide the other.
    const openMark = (i) => {
      const day = f.days[i] ?? {};
      const on = ['started', 'finished'].filter((k) => !off[k]);
      const kind = on.find((k) => Number(day[k]) > 0) ?? on[0] ?? (Number(day.started) > 0 || !Number(day.finished) ? 'started' : 'finished');
      openDay(i, kind, true);
    };
    const openDay = (i, kind, viaMark = false) => {
      if (!f.days[i]) return;
      fromMark = viaMark;
      opening += 1;
      shown = { i, kind };
      const count = Number(f.days[i][kind]) || 0;
      dialog.querySelector('#day-details-title').textContent = `${dayLabel(dateKey(chartFrom, i))}: ${count} Task${count === 1 ? '' : 's'} ${kind === 'started' ? 'Created' : 'Finished'}`;
      fill();
      dialog.showModal();
    };
    dialog.querySelector('button.close').addEventListener('click', () => { if (!busy) dialog.close(); });
    // Chrome lets a page stop only the first Escape's cancel, so Escape is stopped at keydown too.
    dialog.addEventListener('keydown', (e) => { if (busy && e.key === 'Escape') e.preventDefault(); });
    dialog.addEventListener('cancel', (e) => { if (busy) e.preventDefault(); });
    dialog.addEventListener('close', () => {
      // Nothing typed is kept in a closed dialog: it would hold the page's timed refresh and be lost on reopening anyway.
      dialog.querySelector('.day-details-body').innerHTML = '';
      if (!shown) return;
      const back = fromMark ? `.day-mark[data-day="${shown.i}"]` : `.bar-hit[data-day="${shown.i}"][data-series="${shown.kind === 'started' ? 'created' : shown.kind}"]`;
      (chart.querySelector(back) ?? chart.querySelector(`.day-mark[data-day="${shown.i}"], .bar-hit[data-day="${shown.i}"]`))?.focus();
    });
  }
  for (const button of main.querySelectorAll('.fold-toggle')) {
    button.addEventListener('click', () => {
      const shut = button.closest('.report-fold').classList.toggle('collapsed');
      button.setAttribute('aria-expanded', String(!shut));
      button.textContent = shut ? 'Show All' : button.dataset.open;
    });
  }
  const checks = main.querySelector('.health-toggle');
  checks?.addEventListener('click', () => {
    const list = main.querySelector('.health-all');
    list.hidden = !list.hidden;
    checks.setAttribute('aria-expanded', String(!list.hidden));
    checks.textContent = list.hidden ? 'Show All Checks' : 'Hide All Checks';
  });
  main.querySelector('#report-type').addEventListener('change', (e) => redraw(r.project ?? '', picked(), e.target.value));
  putTrail([{ label: 'Reporting' }]);
}

/** The side panel: its heading, its Project picker, and the box wireWeekly fills with the list. */
function weeklySection(projects, pick) {
  const options = [['', 'All Projects'], ...projects.map((p) => [p.slug, p.name])]
    .map(([value, label]) => `<option value="${escapeHtml(value)}"${value === pick.project ? ' selected' : ''}>${escapeHtml(label)}</option>`).join('');
  return `<section class="weekly-reports"><div class="weekly-head">${sectionHead(2, 'Weekly Reports')}
    <select data-weekly="project" aria-label="Project">${options}</select></div>
    <div class="weekly-list"></div></section>`;
}

/**
 * The panel's list from `rows` (`{ slug, id, title, projectName }`, newest
 * first), or null when it could not be read: the first REPORTS_SHOWN, then
 * the rest hidden until Show More Reports opens them in a box with its own
 * scrollbar. Each row names its project only when every project is asked for.
 */
export function weeklyList(rows, everyProject, problem = null) {
  const trouble = problem ? `<p class="error">${escapeHtml(problem)}</p>` : '';
  if (rows == null) return '<p class="quiet">The weekly reports could not be read.</p>';
  if (!rows.length) return `<p class="quiet">No weekly reports yet. One is written each Monday.</p>${trouble}`;
  const item = (x) => `<tr>${everyProject ? `<td>${escapeHtml(x.projectName)}</td>` : ''}<td><a href="${reportHref(x.slug, x.id)}">${escapeHtml(x.title)}</a></td></tr>`;
  const table = (part) => `<div class="table-wrap"><table class="weekly-rows"><thead><tr>${everyProject ? '<th scope="col">Project</th>' : ''}<th scope="col">Time Frame</th></tr></thead><tbody>${part.map(item).join('')}</tbody></table></div>`;
  const more = rows.slice(REPORTS_SHOWN);
  return `${table(rows.slice(0, REPORTS_SHOWN))}${more.length
    ? `<div class="weekly-more" id="weekly-more" hidden>${table(more)}</div>
    <button type="button" class="btn btn-sm weekly-more-button" aria-expanded="false" aria-controls="weekly-more">Show More Reports</button>`
    : ''}${trouble}`;
}

/** Fill the list, and again when the Project picker changes; only the list is redrawn, and the newest ask wins. */
function wireWeekly(panel) {
  const list = panel.querySelector('.weekly-list');
  let asked = 0;
  const load = async () => {
    const mine = ++asked;
    const slug = weeklyPick.project;
    let rows = null;
    let problem = null;
    try {
      if (slug) {
        const read = await api('GET', `/projects/${encodeURIComponent(slug)}/progress-reports`);
        const name = panel.querySelector(`select option[value="${CSS.escape(slug)}"]`)?.textContent ?? slug;
        rows = read.reports.map((x) => ({ slug, id: x.id, title: x.title, projectName: name }));
        problem = read.problem;
      } else {
        const read = await api('GET', '/reports/weekly');
        rows = read.reports;
        problem = read.problem;
      }
    } catch (err) {
      if (err instanceof SignedOut) throw err;
      rows = null;
    }
    if (mine !== asked) return;
    list.innerHTML = weeklyList(rows, !slug, problem);
    const button = list.querySelector('.weekly-more-button');
    button?.addEventListener('click', () => {
      const extra = list.querySelector('.weekly-more');
      extra.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      button.hidden = true;
      extra.querySelector('a')?.focus();
    });
  };
  const run = () => load().catch((err) => {
    if (err instanceof SignedOut) return drawSignIn();
    list.innerHTML = '';
    return showError(err);
  });
  panel.querySelector('select[data-weekly]').addEventListener('change', (e) => {
    weeklyPick = { ...weeklyPick, project: e.target.value };
    run();
  });
  run();
}

/** The button that opens and shuts the `.report-fold` it sits in; `open` is its label while open. */
function foldButton(open = 'Show Less', extra = '') {
  return `<p><button type="button" class="btn btn-sm fold-toggle${extra}" data-open="${open}" aria-expanded="false">Show All</button></p>`;
}

/** The work week FT Coders assumes: 8 hours a day, 5 days. */
const WEEKLY_CODER_HOURS = 40;

/** What a month costs, in dollars, until one is set in the Monthly Cost popup: the figure before months had amounts of their own. */
const MONTHLY_COST = 100;

/** A dollar amount for the page: commas, no cents when whole, never more than two decimals. */
function dollars(n) {
  return `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

/** The Mountain-time calendar month ('YYYY-MM') a day's ISO start falls in. */
function monthOfDay(iso) {
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Denver' }).slice(0, 7);
}

/** How many days 'YYYY-MM' has. */
function daysInMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** 'YYYY-MM' as "September 2026". */
function monthName(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' });
}

/**
 * What the system cost over a timeframe's days (`f.days`, one per day),
 * from GET /monthly-costs (`costs`, null when it could not be read): each
 * day costs its month's amount divided by that month's days; a month with no
 * amount costs nothing and is not counted. `rows` is one per month the
 * timeframe covers from the first settable month on; `monthly` is the cost
 * per 30 days of the counted days (the month's own amount when only one
 * month is counted); `total` is the whole cost. With nothing saved (or
 * unreadable) every day costs MONTHLY_COST ÷ 30 and `fallback` says why.
 */
function costFigures(f, costs) {
  const days = f?.days ?? [];
  if (!costs || !costs.months.length) {
    return { fallback: costs ? 'none-set' : 'unreadable', rows: [], monthly: MONTHLY_COST, total: (MONTHLY_COST / 30) * days.length, days: days.length };
  }
  const amounts = new Map(costs.months.map((m) => [m.month, m]));
  const covered = new Map();
  for (const d of days) {
    const month = monthOfDay(d.day);
    covered.set(month, (covered.get(month) ?? 0) + 1);
  }
  const rows = [...covered].filter(([month]) => month >= costs.first).sort(([a], [b]) => (a < b ? -1 : 1)).map(([month, n]) => {
    const kept = amounts.get(month);
    return { month, days: n, amount: kept ? kept.amount : null, copied: kept ? kept.copied : false, cost: kept ? (kept.amount / daysInMonth(month)) * n : 0 };
  });
  const counted = rows.filter((r) => r.amount != null);
  const total = counted.reduce((n, r) => n + r.cost, 0);
  const countedDays = counted.reduce((n, r) => n + r.days, 0);
  const monthly = counted.length === 1 ? counted[0].amount : countedDays ? (total / countedDays) * 30 : 0;
  return { fallback: null, rows, monthly, total, days: days.length };
}

/** Dollars per human hour for a timeframe: its cost ÷ its human hours; null when no estimates. */
function costPerHour(h, cost) {
  if (!h.estimated || !(Number(h.hours) > 0)) return null;
  return cost.total / Number(h.hours);
}

/** The Monthly Cost and Cost / Hour tiles' figures as HTML, from the timeframe's answer and the monthly amounts. */
function costTiles(f, costs, type) {
  const cost = costFigures(f, costs);
  const quiet = (text) => `<span class="quiet">${text}</span>`;
  const cph = costPerHour(f.humanHours, cost);
  return [dollars(cost.monthly), type ? quiet('every type only') : cph == null ? quiet('no estimates yet') : `$${cph.toFixed(4)}`];
}

/** What each section's "i" popup says, by the section's name (SP-557); the words are the old How It's Counted popup's, moved. */
const SECTION_INFO = {
  'By Type': 'Every type, whichever type is picked above, counted the same way as Task Productivity. Percent is the share each type has of all the tasks finished in the timeframe, as a whole number, so the column adds up to about 100%. A task not given a type yet is counted as No Type Yet, never guessed.',
  'Efficiency': 'Every type, whichever type is picked above, for the finished tasks in the timeframe picked. Live Within a Day is the percent that went Live within 24 hours of first entering Queued; tasks never Queued are left out. Never Needed Your Answer is the percent that never entered Needs your input before going Live; that counts planned approvals (a spec waiting for "go") as well as real questions, and waiting in Ready to launch does not count against it. Tasks Sent Back is the percent that review sent back at least once (a move from In review to Rework), with its counts; it counts tasks, not send-backs. The table splits the same tasks by how many times review sent each back. The figure in brackets compares with the stretch of the same length just before the timeframe; All Time, or a stretch that began before the first task was filed, shows the percent alone.',
  'Who Started': 'Of the tasks finished in the timeframe picked, how many you, a client or an agent session started. Not Recorded: tasks that do not say.',
  'Key Performance Indicators': 'The second row works out three figures from the four above, for the timeframe picked: % Features is Features Completed divided by Tasks Completed; Human Hours / Feature is Human Hours divided by Features Completed, so it counts only the estimates there are; Weekly Hours / FT Coder is always 40, the work week (8 hours a day, 5 days) that FT Coders assumes, and is not worked out from the tasks. The third row is the cost: Monthly Cost is what the AI costs, set for each month in the Monthly Cost popup (each day costs the amount for its month divided by the days in that month), and Cost / Hour is the cost of the timeframe divided by the Human Hours done in it.',
  'Human Hours': "The build loop's estimate, recorded on each pull request, of the hours an experienced programmer new to the code would take to do the same work, for tasks finished in the timeframe picked. An estimate, not a measurement; tasks with none are left out of the total, and counted here.",
  'Where the Time Goes': "Every task's time in the timeframe picked, open ones too, Live left out. Working: in Building; Waiting on You: in Needs your input or Ready to launch with your reply not yet the newest comment, and no merge word of yours still standing; Broken: from a loop's failure note on the task until its next move or your next comment. Waiting for a Lane: everything else, including all of In review, since nothing marks when a review starts, and a loop that failed without writing on the task shows as waiting, not broken.",
  'Weekly Reports': "The weekly Dev Progress Reports the Docs page lists, written each Monday. With a project picked, its 10 newest, newest first; with All Projects, the newest report of each project you can see. Show More Reports adds the rest in a box that scrolls. This panel follows only its own Project picker.",
  'Open Now': 'Tasks in each stage that is not Live, as of right now; the timeframe does not apply.',
  'Outcomes': 'Every task finished in the timeframe picked, and every task closed without finishing in it (Won\'t Do, Duplicate or Test), one row each, newest first; Not Finished is how the task ended, counted in the totals. Sent Back is the times review sent the task back (a move from In review to Rework), added up in the totals; Waiting is time in Needs your input or Ready to launch before going Live. To Finish runs from first entering Queued to entering Live, leaving out tasks never Queued; the totals show the middle (median) task for both times.',
  'Merge Conflicts': "All time. A conflict is a pull request that stopped merging into main, from the loops' notes (a merge that left it conflicting, a merge word refused for a conflict, or a catch-up ticket filed), counted once until it merges cleanly again; all time, per pull request, so the Type picker does not apply. Conflicts and merges are both counted under the wake times and work-in-progress cap in force at the time, so Per Merge compares settings fairly. Open Pull Requests counts the project's tickets with a pull request opened and not yet merged at that moment; Caused By says \"probably\" where no note named the merge and it is the newest one before; Siblings is whether the two tickets were split from one request.",
  'Suggestions': "The Suggest Next Tasks runs finished in the timeframe picked, whatever type is picked above. Shown is the suggestions those runs listed, Filed how many of them became tickets, and the columns after it how those tickets stand now; a ticket filed for several suggestions counts once for each. Run Type is the type the run was asked for, and Guidance whether a line was typed with it. Map runs are not counted. Only runs the tracker kept are here (the newest 50 per project), and runs from before it began keeping them were never saved.",
  // The longest list under Where the Time Goes: the same counting.
  'Tasks with the Most Time': null,
};
SECTION_INFO['Tasks with the Most Time'] = SECTION_INFO['Where the Time Goes'];

/**
 * The "i" beside the Human Hours tile's label (SP-607) and the dialog it opens:
 * how the figure is made and that it is not validated. The words follow
 * docs/HUMAN_HOURS.md, which the dialog links to.
 */
const HOURS_METHOD_INFO = `<button type="button" class="section-info kpi-method-info" aria-haspopup="dialog" aria-label="About How Human Hours Are Estimated" title="About How Human Hours Are Estimated">${INFO_ICON}</button>`
  + '<dialog class="kpi-details section-info-dialog kpi-method-dialog" aria-labelledby="info-human-hours-method"><button type="button" class="close" aria-label="Close">×</button><h2 id="info-human-hours-method">How Human Hours Are Estimated</h2><div class="kpi-details-body">'
  + '<p>When the build loop opens a pull request, it writes one number on the ticket: the hours an experienced programmer new to this code would take to read the ticket, find their way around the files, make the change, write the tests and get it through review. It is whole or half hours, more than 0 and at most 200, with a one-line reason. It is not how long the AI took.</p>'
  + '<p>On a reworked ticket only the newest pull request\'s estimate counts. Tasks with no estimate (everything finished before 2026-11-01) are left out of the total and counted separately. FT Coders, Human Hours / Feature and Cost / Hour are all built on this number.</p>'
  + '<p><strong>It has not been validated.</strong> It is one AI judgment, made by the same session that did the work, and has never been compared with a real programmer\'s time or estimate. It could be off because nothing calibrates it, the builder judges its own work, and nobody checks the reasons.</p>'
  + '<p>To validate it: first read a sample of the reasons against their pull requests; then have a human estimate about ten finished tasks of mixed size, without seeing the number, and compare. This is proposed, not done.</p>'
  + '<p><a href="/docs/spirality/HUMAN_HOURS.md">Read the Full Explanation</a></p>'
  + '</div><div class="row"><button type="button" class="btn">Close</button></div></dialog>';

const infoId = (name) => `info-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

/**
 * A section's heading with its "i" button and the popup the button opens
 * (SP-557), built like the Key Performance Indicators' own dialog and titled
 * with the section's name. The button is icon-only, so it carries a label.
 */
function sectionHead(level, name) {
  const id = infoId(name);
  return `<div class="section-head"><h${level}>${escapeHtml(name)}</h${level}><button type="button" class="section-info" aria-haspopup="dialog" aria-label="About ${escapeHtml(name)}" title="About ${escapeHtml(name)}">${INFO_ICON}</button>`
    + `<dialog class="kpi-details section-info-dialog" aria-labelledby="${id}"><button type="button" class="close" aria-label="Close">×</button><h2 id="${id}">${escapeHtml(name)}</h2><div class="kpi-details-body"><p>${escapeHtml(SECTION_INFO[name])}</p></div><div class="row"><button type="button" class="btn">Close</button></div></dialog></div>`;
}

/** The filters the page shows, as the server's start call takes them. */
export function filmFiltersOf({ project, type, range }) {
  const all = range.preset === 'all';
  return { project: project || null, type: type || null, all, from: all ? null : range.from, to: all ? null : range.to };
}

/** Does a kept film (or the film being made) carry exactly these filters? */
export function filmMatches(film, f) {
  return (film.project ?? null) === f.project && (film.type ?? null) === f.type && Boolean(film.all) === f.all && (f.all || (film.from === f.from && film.to === f.to));
}

/** A film's filters in plain words: project, type and dates. */
export function filmName(f, names, types) {
  const project = f.project ? (names.get(f.project) ?? f.project) : 'All Projects';
  const type = f.type ? (types.find((t) => t.key === f.type)?.label ?? f.type) : 'every type';
  return `${project}, ${type}, ${f.all ? 'All Time' : `${f.from} to ${f.to}`}`;
}

/**
 * What the video button shows. `state` is the server's answer (null until
 * it comes), `current` the filters showing, `problem` the page's own reason
 * the dates cannot be used (or null). A film being made shows whatever the
 * filters say, because only one is made at a time.
 */
export function filmView({ state, current, problem, name }) {
  if (!state) return { mode: 'checking', text: '', title: 'Checking for a Pipeline Video' };
  if (state.making) {
    const percent = Math.round(state.making.percent);
    const which = state.making.filters ? ` for ${name(state.making.filters)}` : '';
    return { mode: 'making', text: `${percent}%`, title: `Making the Pipeline Video${which}: ${percent}% done` };
  }
  const kept = state.films.find((x) => filmMatches(x, current));
  if (kept) return { mode: 'play', text: '', title: `Play the Pipeline Video for ${name(current)}`, film: kept };
  if (problem) return { mode: 'disabled', text: '', title: problem };
  return { mode: 'make', text: '', title: `Make a Pipeline Video for ${name(current)}` };
}

// Each viewBox is cropped to the drawing itself, so the icon's height in the style sheet is the height seen.
const FILM_ICON = '<svg viewBox="2 6 19 12" fill="currentColor" aria-hidden="true" focusable="false"><path d="M4 6h10a2 2 0 0 1 2 2v1.6l5-3v10.8l-5-3V16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z"/></svg>';
const PLAY_ICON = '<svg viewBox="7 4.5 13 15" fill="currentColor" aria-hidden="true" focusable="false"><path d="M7 4.5v15l13-7.5z"/></svg>';

/** The button just right of the filter bar; wireFilm fills in its state. */
export function filmButtonHtml() {
  return '<button type="button" class="film-button" data-mode="checking" aria-label="Checking for a Pipeline Video" title="Checking for a Pipeline Video" aria-live="polite"></button>';
}

/** The player: the film, its caption, Download and Make Again, and the other kept films. */
export function filmPlayerHtml() {
  return '<dialog class="kpi-details film-player" aria-labelledby="film-player-title"><button type="button" class="close" aria-label="Close">×</button><h2 id="film-player-title">Pipeline Video</h2><div class="film-player-body"></div></dialog>';
}

/** The player's inside for one film; every typed or stored word is escaped. */
export function filmPlayerBody(film, others, name) {
  const link = (x, kind) => `/films/${encodeURIComponent(x.id)}/${kind}`;
  const list = others.length
    ? `<h3>Other Kept Films</h3><ul class="film-others">${others.map((x) => `<li><button type="button" class="link film-pick" data-film="${escapeHtml(x.id)}">${escapeHtml(name(x))}</button> <span class="quiet">made ${escapeHtml(when(x.madeAt))}</span></li>`).join('')}</ul>`
    : '';
  return `<p class="film-caption">${escapeHtml(film.caption || name(film))}</p>`
    + `<video class="film-video" controls preload="metadata" src="${link(film, 'play')}"></video>`
    + `<p class="quiet film-made">Made ${escapeHtml(when(film.madeAt))}. Closing count: ${Number(film.closingCount)}.</p>`
    + `<p class="film-result" role="status"></p>`
    + `<div class="row"><a class="btn film-download" href="${link(film, 'download')}" download>Download</a><button type="button" class="btn film-again">Make Again</button></div>${list}`;
}

let filmTimer = null;
/** Failures already shown, each by its time and reason, so no poll or reload says one twice. */
const FILM_SEEN_KEY = 'film-failures-seen';
const filmFailuresShown = new Set();
function failureKey(f) { return `${f.at ?? ''}|${f.reason ?? ''}`; }
function failureSeen(f) {
  const key = failureKey(f);
  if (filmFailuresShown.has(key)) return true;
  try { return (JSON.parse(sessionStorage.getItem(FILM_SEEN_KEY) ?? '[]')).includes(key); } catch { return false; }
}
function markFailureSeen(f) {
  const key = failureKey(f);
  filmFailuresShown.add(key);
  try { sessionStorage.setItem(FILM_SEEN_KEY, JSON.stringify([...filmFailuresShown].slice(-20))); } catch { /* kept in memory only */ }
}

/**
 * The video button and player. State comes from the server (never kept in
 * the page), is checked every few seconds while a film is being made, and
 * only the button's own inside is redrawn, so an open dialog or half-typed
 * note survives. The checking stops when the page is left.
 */
function wireFilm(root, { current, problem, name, isCurrent }) {
  clearTimeout(filmTimer);
  const button = root.querySelector('.film-button');
  const dialog = root.querySelector('dialog.film-player');
  const body = dialog.querySelector('.film-player-body');
  let state = null;
  let wasMaking = false;
  let busy = false;
  const readState = () => api('GET', '/films', undefined, { unrecorded: true, limited: true });
  const draw = () => {
    const view = filmView({ state, current, problem, name });
    button.dataset.mode = view.mode;
    button.title = view.title;
    button.setAttribute('aria-label', view.title);
    button.setAttribute('aria-disabled', String(view.mode === 'disabled' || view.mode === 'checking'));
    button.innerHTML = view.mode === 'making' ? `<span class="film-percent">${escapeHtml(view.text)}</span>` : view.mode === 'play' ? PLAY_ICON : FILM_ICON;
    if (view.mode === 'making') button.setAttribute('aria-busy', 'true'); else button.removeAttribute('aria-busy');
  };
  const note = (text, kind = 'error') => showMessage({ kind, text });
  const apply = (next) => {
    const finished = wasMaking && !next.making;
    state = next;
    wasMaking = Boolean(next.making);
    if (next.failed) {
      if (!failureSeen(next.failed)) { markFailureSeen(next.failed); note(next.failed.reason); }
    } else if (finished && next.films[0]) {
      const made = next.films[0];
      if (!filmMatches(made, current)) note(`The pipeline video for ${name(made)} is ready. Change the filters to match it, and the button plays it.`, 'success');
    }
    draw();
  };
  const tick = async () => {
    if (!isCurrent()) return;
    try { apply(await readState()); } catch (err) {
      if (err instanceof SignedOut) { drawSignIn(); return; }
      if (!isCurrent()) return;
    }
    // Keep asking while the first answer has not come, so the button never sticks on "Checking".
    if (isCurrent() && (state === null || state.making)) filmTimer = setTimeout(tick, FILM_POLL_MS);
  };
  const start = async (filters) => {
    if (busy) return;
    busy = true;
    try {
      apply(await api('POST', '/films', filters));
    } catch (err) {
      if (err instanceof SignedOut) { drawSignIn(); return; }
      note(err instanceof Refused ? err.message : `The film could not be started: ${err.message}`);
      try { apply(await readState()); } catch { /* the button keeps what it showed */ }
    } finally {
      busy = false;
    }
    if (isCurrent() && state?.making) { clearTimeout(filmTimer); filmTimer = setTimeout(tick, FILM_POLL_MS); }
  };
  const show = (film) => {
    const others = (state?.films ?? []).filter((x) => x.id !== film.id);
    body.innerHTML = filmPlayerBody(film, others, name);
    body.querySelector('.film-again').addEventListener('click', async () => {
      dialog.close();
      await start({ project: film.project ?? null, type: film.type ?? null, from: film.from ?? null, to: film.to ?? null, all: Boolean(film.all) });
    });
    for (const pick of body.querySelectorAll('.film-pick')) pick.addEventListener('click', () => show(state.films.find((x) => x.id === pick.dataset.film) ?? film));
    if (!dialog.open) dialog.showModal();
  };
  // Closing the player stops the film: the video lets go of its file.
  dialog.addEventListener('close', () => {
    const video = body.querySelector('video');
    if (video) { video.pause(); video.removeAttribute('src'); video.load(); }
    body.innerHTML = '';
  });
  dialog.querySelector('button.close').addEventListener('click', () => dialog.close());
  button.addEventListener('click', () => {
    const view = filmView({ state, current, problem, name });
    if (view.mode === 'play') show(view.film);
    else if (view.mode === 'make') start(current);
    else if (view.mode === 'making') note(view.title, 'success');
  });
  draw();
  tick();
}

/** Open each section's popup from its "i" button; × and Close shut it. */
function wireSectionInfo(root) {
  const method = root.querySelector('.kpi-method-info');
  if (method) {
    const dialog = method.parentElement.querySelector('dialog');
    for (const b of dialog.querySelectorAll('button.close, .row button')) b.addEventListener('click', () => dialog.close());
    method.addEventListener('click', () => dialog.showModal());
  }
  for (const head of root.querySelectorAll('.section-head')) {
    const dialog = head.querySelector('dialog.section-info-dialog');
    for (const b of dialog.querySelectorAll('button.close, .row button')) b.addEventListener('click', () => dialog.close());
    head.querySelector('button.section-info').addEventListener('click', () => dialog.showModal());
  }
}

/**
 * Not drawn on any page for now (the operator asked for it to be hidden and
 * placed elsewhere later). The Diagnostics panel, from the server's
 * `diagnostics` (tracker/diagnostics.mjs): only what needs attention, over every project
 * the reader can see, whatever the pickers say. A count and one line per
 * alert, then one line per check that is not Green (healthSection). The
 * all-green line is said only when every source was read and found nothing.
 */
export function diagnosticsSection(d, now = Date.now()) {
  const rows = d?.rows ?? [];
  const unread = d ? d.unread : ['alerts'];
  const health = healthSection(d?.health);
  const clear = !rows.length && !unread.length && health.clear;
  const cannot = (source) => `<p class="diagnostics-unread">Cannot tell: ${escapeHtml(source)} could not be read.</p>`;
  const lines = rows.map((x) => `<li>${escapeHtml(x.project)}: <a href="${escapeHtml(x.link)}">${escapeHtml(x.what)}</a> <span class="quiet">${escapeHtml(spanOf(now - Date.parse(x.since)))} ago</span></li>`).join('');
  // No "0" over a source that was not read: it would pass for all clear.
  const alerts = rows.length || (!unread.length && !clear)
    ? `<p class="diagnostics-count">Alerts Needing You: <strong>${rows.length}</strong></p>${lines ? `<ul class="diagnostics-list">${lines}</ul>` : ''}`
    : '';
  return `<h2>Diagnostics</h2>
    ${unread.map(cannot).join('')}${health.unread.map(cannot).join('')}
    ${clear ? `<p class="diagnostics-clear">All ${health.count} checks green.</p>` : `${alerts}${health.attention}`}
    ${health.all}`;
}

/**
 * The checks in `diagnostics.health`: `attention` lists those that are not
 * Green, `all` is every check behind the Show All Checks button, grouped by
 * project in the order given (the Mini first). A state is always a word as
 * well as a colour.
 */
function healthSection(h) {
  const words = { green: 'Green', amber: 'Amber', red: 'Red', 'cannot-tell': 'Cannot Tell' };
  const checks = (h?.rows ?? []).map((x) => ({ ...x, state: words[x.state] ? x.state : 'cannot-tell' }));
  const unread = h ? h.unread : ['overall health'];
  const mark = (x) => `<span class="health-state ${x.state}">${words[x.state]}</span>`;
  const bad = checks.filter((x) => x.state !== 'green');
  const attention = bad.length
    ? `<ul class="diagnostics-list diagnostics-attention">${bad.map((x) => `<li>${mark(x)} ${escapeHtml(x.project)}: ${escapeHtml(x.what)}</li>`).join('')}</ul>`
    : '';
  const groups = new Map();
  for (const x of checks) groups.set(x.project, [...(groups.get(x.project) ?? []), x]);
  const full = [...groups].map(([project, list]) => `<h3>${escapeHtml(project)}</h3><ul class="diagnostics-list">${list.map((x) => `<li>${mark(x)} ${escapeHtml(x.what)}: ${escapeHtml(x.reading)}${(x.links ?? []).map((l) => ` <a href="${escapeHtml(l.href)}">${escapeHtml(l.label)}</a>`).join('')}</li>`).join('')}</ul>`).join('');
  const all = checks.length
    ? `<button type="button" class="btn health-toggle" aria-expanded="false">Show All Checks</button><div class="health-all" hidden>${full}</div>`
    : '';
  return { unread, attention, all, count: checks.length, clear: !unread.length && !bad.length };
}

/**
 * The Task Productivity chart (SP-368): the server's `custom.days`, two
 * bars a day, Tasks Created then Tasks Finished, as SVG in a viewBox so it
 * scales to its box, coloured by classes in app.css (the page's CSP drops
 * inline styles). Each bar's title is its hover text ("Nov 14: 3
 * created"); dates go under the first and last day and enough between to
 * read; the tallest bar's figure tops the scale on the left. Days are
 * named from the Start Date picker's value, one calendar day each, so a
 * clock change never shifts a label. A range with nothing in it keeps the
 * frame and says so.
 */
function productivityChart(days, from, off = {}, marks = new Map()) {
  const list = Array.isArray(days) ? days : [];
  const keyButton = (kind, name) => `<button type="button" class="key ${kind}${off[kind] ? ' off' : ''}" data-series="${kind === 'started' ? 'created' : kind}" aria-pressed="${off[kind] ? 'false' : 'true'}">${name}</button>`;
  const head = `<figcaption><span class="chart-title">Tasks by Day</span>
      <span class="chart-key">${keyButton('started', 'Tasks Created')}${keyButton('finished', 'Tasks Finished')}</span></figcaption>`;
  const fullTop = list.reduce((m, d) => Math.max(m, Number(d.started) || 0, Number(d.finished) || 0), 0);
  const shownTop = list.reduce((m, d) => Math.max(m, off.started ? 0 : Number(d.started) || 0, off.finished ? 0 : Number(d.finished) || 0), 0);
  const top = shownTop || fullTop;
  if (!list.length || fullTop === 0) return `${head}<p class="quiet chart-empty">No tasks created or finished in this range.</p>`;
  const W = 600;
  const H = 100;
  const D = 18;
  const left = 0;
  const right = 8;
  const plotW = W - left - right;
  const slot = plotW / list.length;
  const single = Math.max(1, slot * 0.38);
  const bar = single;
  const start = localDay(from, 12, 0, 0, 0);
  const label = (i) => {
    if (!start) return '';
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i, 12);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  };
  const fix = (n) => Number(n.toFixed(2));
  const step = Math.max(1, Math.ceil(list.length / 6));
  let counts = '';
  const bars = list.map((d, i) => {
    const x = left + i * slot + (slot - 2 * bar) / 2;
    const one = (kind, at, wide) => {
      const count = Number(d[kind]) || 0;
      if (off[kind] || !count) return '';
      const bar = wide ? 2 * single : single;
      const h = (count / top) * H;
      const title = `${escapeHtml(label(i))}: ${count} ${kind === 'started' ? 'created' : kind}`;
      // The count lives in a layer over the plot that is not stretched (see below),
      // placed by percentage of the plot, so it keeps its own size and shape.
      const px = (n, of) => `${fix((n / of) * 100)}%`;
      const spoken = `${label(i)}: ${count} ${kind === 'started' ? 'created' : kind}, open details`;
      counts += `<g class="bar-hit ${kind}" tabindex="0" role="button" data-day="${i}" data-series="${kind === 'started' ? 'created' : kind}" aria-label="${escapeHtml(spoken)}" aria-haspopup="dialog"><rect class="hit" x="${px(at, W)}" y="0" width="${px(bar, W)}" height="100%"><title>${title}</title></rect>`
        + `<rect class="glow" x="${px(at, W)}" y="${px(H - h, H)}" width="${px(bar, W)}" height="${px(h, H)}"></rect>`
        + `<text class="bar-count" x="${px(at + bar / 2, W)}" y="${px(H - h, H)}" dy="-4" text-anchor="middle">${count}</text></g>`;
      return `<rect class="bar ${kind}" x="${fix(at)}" y="${fix(H - h)}" width="${fix(bar)}" height="${fix(h)}"><title>${title}</title></rect>`;
    };
    const alone = off.started || off.finished;
    return one('started', x, alone) + one('finished', alone ? x : x + bar, alone);
  }).join('');
  const dates = list.map((_, i) => {
    const last = i === list.length - 1;
    if (i % step !== 0 && !last) return '';
    if (!last && i > 0 && list.length - 1 - i <= step / 2) return '';
    const anchor = i === 0 ? 'start' : last ? 'end' : 'middle';
    const x = i === 0 ? left : last ? W - right : left + (i + 0.5) * slot;
    return `<text class="chart-label" x="${fix(x)}" y="${D - 5}" text-anchor="${anchor}">${escapeHtml(label(i))}</text>`;
  }).join('');
  // The plot is the one part that stretches (rectangles and lines only, so nothing
  // is squashed); the scale figures and dates are text outside it, at their own size.
  const plot = `<svg class="chart chart-plot${list.length > 90 ? ' dense' : ''}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Tasks created and finished each day, ${list.length} day${list.length === 1 ? '' : 's'}">`
    + `<line class="chart-grid" x1="0" y1="0" x2="${W - right}" y2="0"></line>`
    + `<line class="chart-axis" x1="0" y1="${H}" x2="${W - right}" y2="${H}"></line>${bars}</svg>`;
  // A day with an annotation carries a small mark at the top of the plot, by its date position.
  const marked = list.map((_, i) => {
    const n = marks.get(dateKey(from, i)) ?? 0;
    if (!n) return '';
    return `<circle class="day-mark" data-day="${i}" tabindex="0" role="button" cx="${fix(((left + (i + 0.5) * slot) / W) * 100)}%" cy="7" r="3.5" aria-label="${escapeHtml(`${label(i)}: ${n} annotation${n === 1 ? '' : 's'}`)}"><title>${escapeHtml(`${label(i)}: ${n} annotation${n === 1 ? '' : 's'}`)}</title></circle>`;
  }).join('');
  // Over the plot, one unstretched layer: each bar's count (above it, shown on hover) and glow.
  const layer = `<svg class="chart chart-counts">${counts}${marked}</svg>`;
  return `${head}<div class="chart-body"><div class="chart-scale"><span class="chart-label">${top}</span><span class="chart-label">0</span></div>${plot}${layer}<svg class="chart chart-dates" viewBox="0 0 ${W} ${D}" aria-hidden="true">${dates}</svg></div>`;
}

/**
 * The Outcomes table (SP-502): Sent Back, Waiting on You, Closed (Not
 * Finished) and Time to Finish for the timeframe in one table, from the
 * server's `custom.outcomes`. A Totals row first, then one row per task that
 * finished or was closed without finishing in it, shown only once its Show
 * All button is pressed. Sent Back is the times review sent a task to Rework
 * (the total adds them up), Waiting on You and Time to Finish are medians.
 */
function outcomesHtml(o, endings) {
  if (!o) return sectionHead(2, 'Outcomes');
  const span = (ms) => (ms == null ? none('none counted') : escapeHtml(spanOf(ms)));
  const ended = (key) => escapeHtml(endings.find((k) => k.key === key)?.label ?? key);
  const totals = `<tr class="total"><td class="name">Totals</td><td class="count">${Number(o.sentBack)}</td><td class="count">${o.finished ? span(o.waitingMedian) : none('none finished')}</td><td class="count">${Number(o.closed)}</td><td class="count">${o.finished ? span(o.toFinishMedian) : none('none finished')}</td></tr>`;
  const rows = o.tasks.map((x) => `<tr class="fold-more"><td class="name task" title="${escapeHtml(x.name)}"><a href="/t/${encodeURIComponent(x.id)}">${escapeHtml(x.id)}</a> ${escapeHtml(x.name)}</td><td class="count">${x.sentBack == null ? '' : Number(x.sentBack)}</td><td class="count">${x.waited == null ? '' : span(x.waited)}</td><td class="count">${x.closed ? ended(x.closed) : ''}</td><td class="count">${x.closed ? '' : span(x.toFinish)}</td></tr>`).join('');
  const more = o.total > o.listed ? `<p class="quiet fold-more">The newest ${Number(o.listed)} of ${Number(o.total)} tasks are listed; the totals count every one.</p>` : '';
  return `${sectionHead(2, 'Outcomes')}
    <div class="report-fold collapsed">
    ${foldButton('Show Totals Only', ' outcomes-toggle')}
    <div class="table-wrap"><table class="counts report outcomes"><thead><tr><th>Task</th><th class="count">Sent Back (#)</th><th class="count" title="Waiting on You (Median)">Waiting (Median)</th><th class="count" title="Closed (Not Finished) (#)">Not Finished (#)</th><th class="count" title="Time to Finish (Median)">To Finish (Median)</th></tr></thead><tbody>${totals}${rows}</tbody></table></div>
    ${more}
    </div>`;
}

/**
 * The Suggestions section (SP-568): how the timeframe's Suggest Next Tasks
 * runs were used, from the server's `custom.suggestions`. One row of totals,
 * then the same columns split by the run's type and by whether guidance was
 * given.
 */
export function suggestionsHtml(s) {
  const head = sectionHead(2, 'Suggestions');
  if (!s) return head;
  if (!s.total.runs) return `${head}<p class="quiet">No suggestion runs in this timeframe</p>`;
  const share = (x) => (x.share == null ? none('none shown') : `${Math.round(Number(x.share) * 100)}%`);
  const cells = (x) => [Number(x.runs), Number(x.shown), Number(x.filed), share(x), ...s.endings.map((e) => Number(x.endings[e.key]))]
    .map((v) => `<td class="count">${v}</td>`).join('');
  const table = (cls, name, rows) => `<div class="table-wrap"><table class="counts report ${cls}"><thead><tr><th>${name}</th>${['Runs', 'Shown', 'Filed', 'Percent Filed', ...s.endings.map((e) => escapeHtml(e.label))].map((h) => `<th class="count">${h}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
  const total = `<tr class="total"><td class="name">Totals</td>${cells(s.total)}</tr>`;
  const split = (rows) => total + rows.map((x) => `<tr><td class="name">${escapeHtml(x.label)}</td>${cells(x)}</tr>`).join('');
  return `${head}
    ${table('suggest-by-type', 'Run Type', split(s.byType))}
    ${table('suggest-by-guidance', 'Guidance', split(s.byGuidance))}`;
}

/** A cell with nothing to show: a grey dash whose hover text says why. */
function none(text) {
  return `<span class="quiet" title="${text}">–</span>`;
}

/** A share as a figure to two places: "0.29", or a dash when nothing merged. */
const perMerge = (rate) => (rate == null ? none('nothing merged') : escapeHtml(Number(rate).toFixed(2)));

/** What each note kind is called on the page. */
const CONFLICT_KINDS = { 'main-moved': 'after a merge', 'merge-refused': 'merge refused', 'catch-up': 'catch-up filed' };

/**
 * The Reporting page's Merge Conflicts section (SP-295) from the server's
 * `conflicts` answer (tracker/conflictReport.mjs works every figure out):
 * conflicts per merged pull request by the settings in force, the files
 * that conflict most, how many were between tickets split from one
 * request, and every conflict, newest first, each linking to its ticket.
 * Shut, it is the All Settings figure and the top three files.
 */
function conflictSection(c) {
  if (!c) return '';
  const intro = sectionHead(2, 'Merge Conflicts');
  if (!c.merged && !c.total) return `${intro}<p class="quiet">No merges or conflicts recorded yet.</p>`;
  const range = (g) => (g.since ? `${escapeHtml(when(g.since))} to ${escapeHtml(when(g.until))}` : '');
  const settingRows = c.bySetting.map((g) => `<tr><td class="name">${escapeHtml(g.setting)}</td><td>${range(g)}</td><td class="count">${Number(g.merged)}</td><td class="count">${Number(g.conflicts)}</td><td class="count">${perMerge(g.rate)}</td></tr>`).join('');
  const total = `<tr class="total"><td class="name">All settings</td><td></td><td class="count">${Number(c.merged)}</td><td class="count">${Number(c.total)}</td><td class="count">${perMerge(c.rate)}</td></tr>`;
  const files = c.topFiles.length
    ? `<div class="table-wrap"><table class="counts report conflict-files"><thead><tr><th>File</th><th class="count">Conflicts</th></tr></thead><tbody>${c.topFiles.map((f, i) => `<tr${i < 3 ? '' : ' class="fold-more"'}><td class="name"><code>${escapeHtml(f.file)}</code></td><td class="count">${Number(f.count)}</td></tr>`).join('')}</tbody></table></div>
      <p class="quiet fold-more">From the ${Number(c.withFiles)} of ${Number(c.total)} conflicts whose note names its files.</p>`
    : '<p class="quiet">No conflict note names its files yet.</p>';
  const siblings = `<p class="conflict-siblings">Between tickets split from one request: <strong>${Number(c.siblings.count)}</strong> of the ${Number(c.siblings.known)} conflicts whose cause is known.</p>`;
  const cause = (x) => {
    if (!x.causedBy) return none('not known');
    const pr = `PR #${Number(x.causedBy.pr)}`;
    const ticket = x.causedBy.ticket ? ` (<a href="/t/${encodeURIComponent(x.causedBy.ticket)}">${escapeHtml(x.causedBy.ticket)}</a>)` : '';
    return `${x.causedBy.inferred ? '<span class="quiet">probably</span> ' : ''}${pr}${ticket}`;
  };
  const rows = c.conflicts.map((x) => `<tr>
      <td class="when">${escapeHtml(when(x.at))}</td>
      <td class="ticket"><a href="/t/${encodeURIComponent(x.ticket)}">${escapeHtml(x.ticket)}</a></td>
      <td class="name task" title="${escapeHtml(x.name)}">${escapeHtml(x.name)}</td>
      <td class="count">${x.pr == null ? '' : `#${Number(x.pr)}`}</td>
      <td>${x.kinds.map((k) => escapeHtml(CONFLICT_KINDS[k] ?? k)).join(', ')}</td>
      <td>${cause(x)}</td>
      <td>${escapeHtml(statusName(x.status))}</td>
      <td class="count">${x.prOpenMs == null ? none('not known') : escapeHtml(spanOf(x.prOpenMs))}</td>
      <td class="count">${Number(x.openPrs)}</td>
      <td>${x.sibling == null ? '' : x.sibling ? 'yes' : 'no'}</td>
      <td class="settings">${escapeHtml(x.setting)}</td>
      <td class="files">${x.files.length ? x.files.map((f) => `<code>${escapeHtml(f)}</code>`).join(' ') : none('not named')}</td>
    </tr>`).join('');
  const list = c.conflicts.length
    ? `<div class="table-wrap"><table class="counts report conflict-list"><thead><tr><th>When</th><th>Task</th><th>Name</th><th class="count">Pull Request</th><th>Seen As</th><th>Caused By</th><th>Stage Then</th><th class="count">Open For</th><th class="count">Open Pull Requests</th><th>Siblings</th><th>Settings Then</th><th>Files</th></tr></thead><tbody>${rows}</tbody></table></div>
      ${c.total > c.listed ? `<p class="quiet">The newest ${Number(c.listed)} of ${Number(c.total)} are listed; the counts above cover every one.</p>` : ''}`
    : '<p class="quiet">No conflict recorded yet.</p>';
  const summary = `<p class="conflict-summary">Conflicts per merge: <strong>${perMerge(c.rate)}</strong> (${Number(c.total)} conflict${Number(c.total) === 1 ? '' : 's'}, ${Number(c.merged)} merged)</p>`;
  return `${intro}
    <div class="report-fold collapsed">
    ${summary}
    ${foldButton()}
    <div class="fold-more">
    <div class="table-wrap"><table class="counts report conflict-settings"><thead><tr><th>Settings in Force</th><th>Dates</th><th class="count">Merged</th><th class="count">Conflicts</th><th class="count" title="Per Merged Pull Request">Per Merge</th></tr></thead><tbody>${settingRows}${total}</tbody></table></div>
    ${siblings}
    </div>
    <h3>Files That Conflict Most</h3>
    ${files}
    <div class="fold-more">
    <h3>Every Conflict</h3>
    ${list}
    </div>
    </div>`;
}

/** A date picker's value (YYYY-MM-DD) for a local calendar day. */
function pickerDay(date) {
  const two = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/**
 * The timeframes the dropdown offers (SP-496), with the days back from today
 * each starts at; All Time has no dates and Custom Range keeps the ones picked.
 * `whole` marks the two presets that end yesterday, so the last day is a whole
 * one and never today's partial day.
 */
const TIMEFRAMES = [
  { key: 'week', label: 'Last 7 Days', days: 7, whole: true },
  { key: 'month', label: 'Last 30 Days', days: 30, whole: true },
  { key: 'quarter', label: 'Last Quarter', days: 90 },
  { key: 'all', label: 'All Time', days: null },
  { key: 'custom', label: 'Custom Range', days: null },
];

/** A preset timeframe as `{ preset, from, to }`: its dates in the browser's own time zone, today last (yesterday for the `whole` presets); All Time has none. */
function timeframeOf(preset, today = new Date()) {
  const t = TIMEFRAMES.find((x) => x.key === preset);
  if (!t || t.days == null) return { preset, from: '', to: '' };
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - t.days);
  const end = t.whole ? new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1) : today;
  return { preset, from: pickerDay(start), to: pickerDay(end) };
}

/** A picker's YYYY-MM-DD as a local Date at `hours:minutes:seconds.ms`, or null when it is not one. */
function localDay(value, ...time) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), ...time) : null;
}

/** The calendar date ('YYYY-MM-DD') of the chart's `i`th day, counting from the Start Date's value, the date the chart's label names. */
function dateKey(from, i) {
  const start = localDay(from, 12, 0, 0, 0);
  if (!start) return '';
  const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i, 12);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** "Oct 14, 2026" for a picker's value. */
function dayLabel(value) {
  const day = localDay(value, 0, 0, 0, 0);
  return day ? day.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : value;
}

/**
 * The longest range the pickers may ask for, in days counting both picked
 * days: the server's REPORT_RANGE_MAX_DAYS in tracker/server.mjs, which
 * refuses a longer one. Change both together.
 */
const REPORT_RANGE_MAX_DAYS = 731;

/**
 * Why the pickers' range cannot be asked for, or null when it can: both
 * dates picked, the start not after the end, and two years at most.
 */
function rangeProblem(picked) {
  if (!picked?.from || !picked?.to) return 'Pick both a start date and an end date.';
  if (picked.from > picked.to) return 'The start date is after the end date.';
  const days = (Date.parse(picked.to) - Date.parse(picked.from)) / 86_400_000 + 1;
  return days > REPORT_RANGE_MAX_DAYS ? 'Pick a range of two years or less.' : null;
}

/**
 * GET /reports for a project ('' for all), a type ('' for every type,
 * SP-347) and the timeframe: `range=all` for All Time, else, when the
 * pickers' range has no rangeProblem, the custom range from the start of the
 * start date to the end of the end date, local time (SP-240). A range the server would refuse is left out, so changing the
 * project or Type with one picked still draws the page.
 */
function reportsPath(slug, range, type = '') {
  const query = new URLSearchParams();
  if (slug) query.set('project', slug);
  if (type) query.set('type', type);
  const from = localDay(range?.from, 0, 0, 0, 0);
  const to = localDay(range?.to, 23, 59, 59, 999);
  if (range?.preset === 'all') {
    query.set('range', 'all');
  } else if (from && to && !rangeProblem(range)) {
    query.set('from', from.toISOString());
    query.set('to', to.toISOString());
  }
  const text = query.toString();
  return `/reports${text ? `?${text}` : ''}`;
}

/**
 * The popups behind the Key Performance Indicators (SP-518): each figure's
 * button opens the tasks it counts, from the answer's `lists` (so a list
 * adds up to its figure), under a title naming the figure and the timeframe.
 * Human Hours lists the finished tasks with an estimate and counts the rest;
 * FT Coders shows its sum as plain arithmetic.
 */
export function kpiPopup(key, f, range, type = '', costs = null, editing = false) {
  const lists = f.lists;
  const hoursOf = (n) => `${Number(n)} hour${Number(n) === 1 ? '' : 's'}`;
  const link = (x) => `<a href="/t/${encodeURIComponent(x.id)}">${escapeHtml(x.id)}</a>`;
  const finishedOn = (x) => escapeHtml(new Date(x.at).toLocaleDateString('en-US', { timeZone: 'America/Denver', month: 'short', day: 'numeric', year: 'numeric' }));
  const typeName = (x) => escapeHtml(x.type === 'none' ? 'No Type Yet' : x.type === 'ux' ? 'UX' : x.type.charAt(0).toUpperCase() + x.type.slice(1));
  const grid = (headers, rows, foot = '') => `<div class="table-wrap"><table class="counts report kpi-list"><thead><tr>${headers.map((h, i) => `<th${i === 1 ? '' : ' class="count"'}>${h}</th>`).join('')}</tr></thead><tbody>${rows}</tbody>${foot}</table></div>`;
  const taskRows = (list) => list.map((x) => `<tr><td class="count">${link(x)}</td><td class="name task" title="${escapeHtml(x.name)}">${escapeHtml(x.name)}</td><td class="count">${typeName(x)}</td><td class="count">${finishedOn(x)}</td></tr>`).join('');
  const timeframe = range.preset === 'all' ? 'All Time' : (range.preset === 'custom' ? null : TIMEFRAMES.find((t) => t.key === range.preset)?.label) ?? `${range.from} to ${range.to}`;
  const empty = '<p class="quiet">No task finished in this timeframe.</p>';
  if (key === 'tasks' || key === 'features') {
    const list = key === 'tasks' ? lists.tasks : lists.features;
    return {
      title: `${key === 'tasks' ? 'Tasks Completed' : 'Features Completed'}: ${list.length}, ${timeframe}`,
      body: list.length ? grid(['Task', 'Name', 'Type', 'Finished On'], taskRows(list)) : empty,
    };
  }
  const hours = f.humanHours;
  // Features Completed counts every type while Tasks Completed and Human Hours count the picked one, so a ratio of them means nothing (SP-556).
  if (type && (key === 'featurePct' || key === 'hoursPerFeature')) {
    return {
      title: `${key === 'featurePct' ? '% Features' : 'Human Hours / Feature'}: every type only, ${timeframe}`,
      body: '<p class="quiet">Features Completed counts every type, but the other figures count only the Type picked, so this figure is shown only when Type is Any.</p>',
    };
  }
  if (key === 'featurePct') {
    const n = Number(f.byType.feature.finished);
    const total = Number(f.finished);
    return {
      title: `% Features: ${total > 0 ? `${Math.round((n / total) * 100)}%` : 'no task finished'}, ${timeframe}`,
      body: total > 0 ? `<p class="kpi-sum">${n} feature${n === 1 ? '' : 's'} ÷ ${total} task${total === 1 ? '' : 's'} = <strong>${Math.round((n / total) * 100)}%</strong></p>` : empty,
    };
  }
  if (key === 'hoursPerFeature') {
    const n = Number(f.byType.feature.finished);
    const per = n > 0 && hours.estimated ? Math.round((Number(hours.hours) / n) * 10) / 10 : null;
    return {
      title: `Human Hours / Feature: ${per ?? (n > 0 ? 'no estimates yet' : 'no feature finished')}, ${timeframe}`,
      body: per != null ? `<p class="kpi-sum">${escapeHtml(hoursOf(hours.hours))} ÷ ${n} feature${n === 1 ? '' : 's'} = <strong>${per}</strong></p><p class="quiet">The hours are the tasks listed under Human Hours.</p>`
        : (n > 0 ? '<p class="quiet">No estimates yet in this timeframe.</p>' : '<p class="quiet">No feature finished in this timeframe.</p>'),
    };
  }
  if (key === 'monthlyCost') {
    const cost = costFigures(f, costs);
    const fallbackText = { 'none-set': `<p class="quiet">No month has an amount yet, so every month counts as ${dollars(MONTHLY_COST)} until one is saved.</p>`, unreadable: `<p class="quiet">The monthly amounts could not be read, so every month counts as ${dollars(MONTHLY_COST)}.</p>` };
    const rows = cost.rows.map((x) => `<tr><td class="name">${escapeHtml(monthName(x.month))}</td><td class="count">${x.amount == null ? '<span class="quiet">not set</span>' : escapeHtml(dollars(x.amount))}</td><td class="count">${x.amount == null ? '' : x.copied ? 'Copied from the month before' : 'Typed in'}</td><td class="count">${x.days} day${x.days === 1 ? '' : 's'}</td><td class="count">${escapeHtml(dollars(x.cost))}</td></tr>`).join('');
    const foot = `<tfoot><tr><th scope="row" colspan="4">Total</th><td class="count">${escapeHtml(dollars(cost.total))}</td></tr></tfoot>`;
    const table = cost.fallback ? fallbackText[cost.fallback] : `<div class="table-wrap"><table class="counts report kpi-list monthly-costs"><thead><tr><th>Month</th><th class="count">Amount</th><th class="count">Source</th><th class="count">Days</th><th class="count">Cost</th></tr></thead><tbody>${rows}</tbody>${foot}</table></div>`;
    return {
      title: `Monthly Cost: ${dollars(cost.monthly)}, ${timeframe}`,
      body: `${table}${editing && costs ? monthlyCostEditor(costs) : ''}`,
    };
  }
  if (key === 'costPerHour') {
    if (type) return { title: `Cost / Hour: Every Type Only, ${timeframe}`, body: '<p class="quiet">The cost is not split by type, so this figure is shown only when Type is Any.</p>' };
    const cost = costFigures(f, costs);
    const cph = costPerHour(hours, cost);
    return {
      title: `Cost / Hour: ${cph == null ? 'no estimates yet' : `$${cph.toFixed(4)}`}, ${timeframe}`,
      body: cph == null ? '<p class="quiet">No estimates yet in this timeframe.</p>'
        : `<p class="kpi-sum">${escapeHtml(dollars(cost.total))} cost ÷ ${escapeHtml(hoursOf(hours.hours))} = <strong>$${cph.toFixed(4)}</strong></p><p class="quiet">The cost is each day's share of its month's amount, added up over ${cost.days} day${cost.days === 1 ? '' : 's'}; the hours are the tasks listed under Human Hours.</p>`,
    };
  }
  if (key === 'weekHours') {
    return {
      title: `Weekly Hours / FT Coder: ${WEEKLY_CODER_HOURS}, ${timeframe}`,
      body: `<p class="kpi-sum">8 hours a day × 5 days = <strong>${WEEKLY_CODER_HOURS}</strong></p><p class="quiet">Not worked out from the tasks: it is the work week that FT Coders assumes.</p>`,
    };
  }
  if (key === 'hours') {
    const counted = lists.tasks.filter((x) => x.hours != null);
    const rows = counted.map((x) => `<tr><td class="count">${link(x)}</td><td class="name task" title="${escapeHtml(x.name)}">${escapeHtml(x.name)}</td><td class="count">${escapeHtml(hoursOf(x.hours))}</td></tr>`).join('');
    const foot = `<tfoot><tr><th scope="row" colspan="2">Total</th><td class="count">${escapeHtml(hoursOf(hours.hours ?? 0))}</td></tr></tfoot>`;
    const left = lists.tasks.length - counted.length;
    return {
      title: `Human Hours: ${hoursOf(Math.round(Number(hours.hours ?? 0)))}, ${timeframe}`,
      body: (counted.length ? grid(['Task', 'Name', 'Estimated Hours'], rows, foot) : '<p class="quiet">No estimates yet in this timeframe.</p>')
        + (left > 0 ? `<p class="quiet">${left} finished task${left === 1 ? '' : 's'} with no estimate, left out of the total.</p>` : ''),
    };
  }
  const coders = hours.estimated ? Math.round((Number(hours.hours) / (Number(hours.days) * 5 / 7) / 8) * 10) / 10 : null;
  return {
    title: `FT Coders: ${coders ?? 'no estimates yet'}, ${timeframe}`,
    body: coders == null ? '<p class="quiet">No estimates yet in this timeframe.</p>'
      : `<p class="kpi-sum">${escapeHtml(hoursOf(hours.hours))} ÷ (${Number(hours.days)} day${Number(hours.days) === 1 ? '' : 's'} × 5/7) ÷ 8 hours a day = <strong>${coders}</strong></p><p class="quiet">The hours are the tasks listed under Human Hours.</p>`,
  };
}

/**
 * The admin's editor in the Monthly Cost popup: one row per month from the
 * first settable month to next month, newest first, an amount field and a
 * Save button each; a month with no amount (next month, before it begins) is empty.
 */
function monthlyCostEditor(costs) {
  const kept = new Map(costs.months.map((m) => [m.month, m.amount]));
  const months = [];
  for (let [y, m] = costs.next.split('-').map(Number); `${y}-${String(m).padStart(2, '0')}` >= costs.first; m === 1 ? (y--, m = 12) : m--) months.push(`${y}-${String(m).padStart(2, '0')}`);
  const rows = months.map((month) => `<tr data-month="${month}"><td class="name"><label for="cost-${month}">${escapeHtml(monthName(month))}</label></td><td class="count"><input id="cost-${month}" class="cost-amount" type="text" inputmode="decimal" autocomplete="off" value="${kept.has(month) ? escapeHtml(String(kept.get(month))) : ''}"></td><td class="count"><button type="button" class="btn btn-sm cost-save">Save</button></td><td class="cost-result" role="status"></td></tr>`).join('');
  return `<h3>Set the Amount for Each Month</h3><div class="table-wrap"><table class="counts report monthly-cost-editor"><thead><tr><th>Month</th><th class="count">Amount ($)</th><th></th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

/**
 * The amount typed for a month as a number, or null when it is not a number
 * from 0 to 1,000,000 with at most two decimals (the server checks again).
 */
export function costTyped(text) {
  const t = String(text ?? '').trim().replace(/^\$/, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const n = Number(t);
  return n <= 1_000_000 ? n : null;
}

/** Open a figure's popup on a click or Enter, and fill it from the timeframe's answer each time. */
function wireKpiPopups(pod, f, range, type = '', costs = null, editing = false) {
  if (!pod || !f) return;
  const dialog = pod.querySelector('dialog.kpi-figure-details');
  let current = costs;
  /** Draw a figure's popup (or leave it be) and the two cost tiles from the amounts as they now are. */
  const show = (key) => {
    const shown = kpiPopup(key, f, range, type, current, editing);
    dialog.querySelector('#kpi-details-title').textContent = shown.title;
    dialog.querySelector('.kpi-details-body').innerHTML = shown.body;
    return dialog.querySelector('.kpi-details-body');
  };
  const redrawTiles = () => {
    const [monthly, perHour] = costTiles(f, current, type);
    pod.querySelector('button[data-kpi="monthlyCost"]').closest('.kpi').querySelector('dd').innerHTML = monthly;
    pod.querySelector('button[data-kpi="costPerHour"]').closest('.kpi').querySelector('dd').innerHTML = perHour;
  };
  for (const b of dialog.querySelectorAll('button.close, .row button')) b.addEventListener('click', () => dialog.close());
  /** Each month's Save button: check, store, read back, then redraw the tiles and this popup. */
  const wireSaves = (body) => {
    for (const save of body.querySelectorAll('button.cost-save')) {
      save.addEventListener('click', async () => {
        const tr = save.closest('tr');
        const month = tr.dataset.month;
        const result = tr.querySelector('.cost-result');
        const amount = costTyped(tr.querySelector('input').value);
        if (amount == null) { result.textContent = 'Not saved: type an amount from 0 to 1,000,000 with at most two decimals.'; return; }
        save.disabled = true;
        result.textContent = 'Saving…';
        try {
          current = await api('PUT', '/monthly-costs', { month, amount });
        } catch (err) {
          if (err instanceof SignedOut) throw err;
          result.textContent = `Not saved: ${err.message}`;
          save.disabled = false;
          return;
        }
        redrawTiles();
        const again = show('monthlyCost');
        wireSaves(again);
        again.querySelector(`tr[data-month="${month}"] .cost-result`).textContent = 'Saved.';
      });
    }
  };
  for (const b of pod.querySelectorAll('button.kpi-open')) {
    b.addEventListener('click', () => {
      wireSaves(show(b.dataset.kpi));
      dialog.showModal();
    });
  }
}
