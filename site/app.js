import * as model from './model.js';
import { decryptEnvelope, decryptProgram } from './crypto.js';
import * as sync from './sync.js';

const PROGRAM_KEY = 'liftlog.program.v1';
const LOGS_KEY = 'liftlog.logs.v1';
const PREFS_KEY = 'liftlog.prefs.v1';
const KEY_KEY = 'liftlog.key.v1';
const PREMIGRATION_KEY = 'liftlog.backup.premigration.v1';
const IMPORT_BACKUP_KEY = 'liftlog.backup.before-import.v1';
const TRANSFER_DISMISS_KEY = 'liftlog.transfer.dismissed';
const FETCH_ERROR = 'The program could not be downloaded. Connect once, then open your link again.';
const KEY_ERROR = "This link didn't unlock the program.";

const app = document.getElementById('app');
const state = {
  program: null,
  logs: model.emptyLogs(),
  prefs: { unit: 'lb', rpe: false, sound: true, notify: false },
  key: '',
  error: '',
  unlockError: '',
  draft: '',
  ready: false,
  sheet: null,
  transferNote: '',
  transferSummary: '',
  showTransferBox: false,
  transferDraft: '',
  syncConfig: null,
  syncNotice: '',
  restoreNotice: '',
  lastBackupAt: '',
  cloudBusy: false,
};
let shownRoute = '';
let lastFocused = '';
let bootedAt = 0;
let syncTimer = 0;
let syncing = false;
let restoredFromCloud = false;
let toastTimer = 0;

function readStored(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function persist() {
  if (state.program) localStorage.setItem(PROGRAM_KEY, JSON.stringify(state.program));
  localStorage.setItem(LOGS_KEY, JSON.stringify(state.logs));
  localStorage.setItem(PREFS_KEY, JSON.stringify(state.prefs));
  if (state.key) localStorage.setItem(KEY_KEY, state.key);
  state.error = state.error === 'Could not save on this phone (storage is blocked or full).' ? '' : state.error;
}

/** One raw copy of whatever was already stored, written once, never replaced. */
function ensurePremigrationBackup() {
  try {
    if (localStorage.getItem(PREMIGRATION_KEY)) return;
    const logs = localStorage.getItem(LOGS_KEY);
    const program = localStorage.getItem(PROGRAM_KEY);
    if (logs == null && program == null) return;
    localStorage.setItem(PREMIGRATION_KEY, JSON.stringify({
      writtenAt: new Date().toISOString(),
      reason: 'before-v3',
      program,
      logs,
      prefs: localStorage.getItem(PREFS_KEY),
    }));
  } catch {
    /* a failed safety copy must not block loading the existing logs */
  }
}

function snapshotBeforeImport() {
  const payload = JSON.stringify({
    writtenAt: new Date().toISOString(),
    program: localStorage.getItem(PROGRAM_KEY),
    logs: localStorage.getItem(LOGS_KEY),
    prefs: localStorage.getItem(PREFS_KEY),
  });
  localStorage.setItem(IMPORT_BACKUP_KEY, payload);
}

function loadStored() {
  ensurePremigrationBackup();
  const program = readStored(PROGRAM_KEY);
  const logs = readStored(LOGS_KEY);
  const prefs = readStored(PREFS_KEY);
  try {
    state.key = localStorage.getItem(KEY_KEY) || '';
  } catch {
    state.key = '';
  }
  if (program) {
    try {
      model.validateProgram(program);
      state.program = program;
    } catch {
      state.unlockError = 'The saved program could not be read.';
    }
  }
  state.logs = model.migrateLogs(logs);
  if (prefs && typeof prefs === 'object') {
    if (prefs.unit === 'kg' || prefs.unit === 'lb') state.prefs.unit = prefs.unit;
    if (typeof prefs.rpe === 'boolean') state.prefs.rpe = prefs.rpe;
    if (typeof prefs.sound === 'boolean') state.prefs.sound = prefs.sound;
    if (typeof prefs.notify === 'boolean') state.prefs.notify = prefs.notify;
  }
  state.lastBackupAt = sync.readLastBackup(localStorage);
}

function entries() {
  return state.program ? model.buildEntries(state.program) : [];
}

function findEntry(week, day) {
  return entries().find((entry) => entry.week === week && entry.day === day) || null;
}

function formatHash(path) {
  const route = path.startsWith('/') ? path : `/${path}`;
  return state.key ? `#k=${state.key}&${route}` : `#${route}`;
}

function currentRoute() {
  const parsed = model.parseHash(location.hash);
  const parts = parsed.route.split('/').filter(Boolean);
  if (parts[0] === 'day') return { name: 'day', week: Number(parts[1]), day: Number(parts[2]) };
  if (parts[0] === 'program') return { name: 'program' };
  if (parts[0] === 'settings') return { name: 'settings' };
  if (parts[0] === 'transfer') return { name: 'transfer' };
  if (parts[0] === 'glossary') return { name: 'glossary' };
  if (parts[0] === 'deload') return { name: 'deload' };
  return { name: 'train' };
}

function hashMatches(path) {
  const want = model.parseHash(formatHash(path));
  const have = model.parseHash(location.hash);
  return want.key === have.key && want.route === have.route;
}

function replaceHash(path) {
  if (hashMatches(path)) return false;
  location.replace(formatHash(path));
  return true;
}

function go(path) {
  if (hashMatches(path)) {
    render();
    return false;
  }
  location.hash = formatHash(path);
  return true;
}

function h(tag, props = {}, kids = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  const list = Array.isArray(kids) ? kids.flat() : [kids];
  for (const kid of list) {
    if (kid == null || kid === false || kid === '') continue;
    node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

function icon(name) {
  const paths = {
    train: '<path d="M4 10h16M7 10v8M17 10v8M6 18h4M14 18h4M8 6h8l1 4H7z"/>',
    program: '<path d="M5 6h14M5 12h14M5 18h10"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4"/>',
  };
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = paths[name] || '';
  return svg;
}

function tabbar(active) {
  const tabs = [
    ['train', '/', 'Train', 'train'],
    ['program', '/program', 'Program', 'program'],
    ['settings', '/settings', 'Settings', 'settings'],
  ];
  return h('nav', { class: 'tabbar', 'aria-label': 'Primary' }, tabs.map(([name, path, label, glyph]) => (
    h('a', {
      class: 'tab',
      href: formatHash(path),
      'aria-current': active === name ? 'page' : false,
    }, [icon(glyph), label])
  )));
}

function errorBlock() {
  const message = state.error || (!state.program ? state.unlockError : '');
  return message ? h('p', { class: 'alert', role: 'alert' }, message) : null;
}

function remember() {
  try {
    persist();
  } catch {
    state.error = 'Could not save on this phone (storage is blocked or full).';
    const save = document.getElementById('save-state');
    if (save) save.textContent = 'Not saved';
    return false;
  }
  const save = document.getElementById('save-state');
  if (save) save.textContent = 'Saved';
  return true;
}

function githubApiBase() {
  return window.__LIFTLOG_GITHUB_API__ || sync.DEFAULT_API;
}

function showToast(message) {
  const toast = document.getElementById('sync-toast');
  if (!toast || !message) return;
  toast.hidden = false;
  toast.textContent = message;
  document.body.classList.add('toast-open');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
    document.body.classList.remove('toast-open');
  }, 3200);
}

function cloudConfigured() {
  return Boolean(state.syncConfig);
}

function markPendingSync() {
  sync.writePending(localStorage, true);
}

function sessionCompleted(entry) {
  return Boolean(entry && state.logs.sessions[model.sessionId(entry)]?.completed);
}

function backupLabel(entry) {
  if (!entry) return sync.formatBackupMessage(null, model.isoDate());
  return sync.formatBackupMessage({
    week: entry.week,
    day: entry.day,
    workout: model.entryWorkout(entry),
  });
}

function applyPrefs(prefs) {
  if (!prefs || typeof prefs !== 'object') return;
  if (prefs.unit === 'kg' || prefs.unit === 'lb') state.prefs.unit = prefs.unit;
  if (typeof prefs.rpe === 'boolean') state.prefs.rpe = prefs.rpe;
  if (typeof prefs.sound === 'boolean') state.prefs.sound = prefs.sound;
  if (typeof prefs.notify === 'boolean') state.prefs.notify = prefs.notify;
}

async function loadSyncEnvelope() {
  const injected = window.__LIFTLOG_SYNC_ENVELOPE__;
  if (injected && typeof injected === 'object' && injected.ct) return injected;
  try {
    const response = await fetch('./sync.enc.json');
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

async function loadSyncConfig() {
  state.syncConfig = null;
  if (!state.key) return;
  const envelope = await loadSyncEnvelope();
  if (!envelope) return;
  try {
    const raw = await decryptEnvelope(envelope, state.key);
    state.syncConfig = sync.validateSyncConfig(raw);
  } catch {
    state.syncConfig = null;
  }
}

async function restoreFromCloud({ silent } = {}) {
  if (!cloudConfigured() || !navigator.onLine) return { restored: 0, merged: false };
  try {
    const remote = await sync.downloadRemote(state.syncConfig, {
      apiBase: githubApiBase(),
      key: state.key,
    });
    const remoteCount = model.sessionCount(remote.backup?.logs);
    if (!remote.backup || remoteCount === 0) return { restored: 0, merged: false };
    const localCount = model.sessionCount(state.logs);
    if (localCount === 0) {
      state.logs = model.migrateLogs(remote.backup.logs);
      if (!state.program && remote.backup.program) {
        try {
          model.validateProgram(remote.backup.program);
          state.program = remote.backup.program;
        } catch {
          /* keep the unlocked program */
        }
      }
      applyPrefs(remote.backup.prefs);
      persist();
      restoredFromCloud = true;
      const notice = `Restored ${remoteCount} sessions from cloud backup`;
      state.restoreNotice = notice;
      if (!silent) showToast(notice);
      return { restored: remoteCount, merged: false };
    }
    const merged = sync.mergeCloudLogs(state.logs, remote.backup.logs);
    const before = JSON.stringify(state.logs);
    state.logs = merged.logs;
    if (JSON.stringify(state.logs) !== before) {
      persist();
      return { restored: 0, merged: true };
    }
    return { restored: 0, merged: false };
  } catch {
    return { restored: 0, merged: false };
  }
}

async function runCloudSync({ entry, toast, manual } = {}) {
  if (!cloudConfigured()) return { ok: false, skipped: true };
  if (syncing) {
    markPendingSync();
    return { ok: false, queued: true };
  }
  if (!navigator.onLine) {
    markPendingSync();
    if (toast) showToast('Saved on phone · will back up when online');
    if (state.ready && currentRoute().name === 'transfer') render();
    return { ok: false, offline: true };
  }
  syncing = true;
  state.cloudBusy = true;
  try {
    const result = await sync.pushBackup({
      config: state.syncConfig,
      program: state.program,
      logs: state.logs,
      prefs: state.prefs,
      key: state.key,
      message: backupLabel(entry),
      apiBase: githubApiBase(),
    });
    if (result.skippedEmpty) {
      sync.writePending(localStorage, false);
      return result;
    }
    if (result.logs) {
      const merged = sync.mergeCloudLogs(state.logs, result.logs);
      state.logs = merged.logs;
      persist();
    }
    const stamp = new Date().toISOString();
    state.lastBackupAt = stamp;
    sync.writeLastBackup(localStorage, stamp);
    sync.writePending(localStorage, false);
    state.syncNotice = 'Backed up ✓';
    if (toast) showToast('Backed up ✓');
    if (state.ready && (manual || currentRoute().name === 'transfer' || currentRoute().name === 'settings')) render();
    return result;
  } catch {
    markPendingSync();
    if (toast) showToast(navigator.onLine ? 'Saved on phone · will back up when online' : 'Saved on phone · will back up when online');
    if (state.ready && currentRoute().name === 'transfer') render();
    return { ok: false };
  } finally {
    syncing = false;
    state.cloudBusy = false;
  }
}

function scheduleCloudSync(entry) {
  if (!cloudConfigured()) return;
  markPendingSync();
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    runCloudSync({ entry, toast: false });
  }, 700);
}

function retryPendingSync() {
  if (!cloudConfigured()) return;
  if (!sync.readPending(localStorage)) return;
  runCloudSync({ toast: true });
}

function maybeSyncCompletedEdit(entry) {
  if (sessionCompleted(entry)) scheduleCloudSync(entry);
}

function isStandalone() {
  return window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
}

function renderEmpty() {
  document.title = 'Lift Log';
  return h('main', { class: 'screen', 'data-screen': 'empty' }, [
    h('h1', { class: 'screen-title' }, 'Lift Log'),
    h('p', {}, 'Open your personal link on this iPhone. The program stays on this device.'),
    errorBlock(),
    tabbar(''),
  ]);
}

function renderProgram() {
  document.title = 'Program · Lift Log';
  const list = entries();
  const next = model.nextUp(list, state.logs);
  const progress = model.workoutProgress(list, state.logs);
  const weeks = new Map();
  for (const entry of list) {
    if (!weeks.has(entry.week)) weeks.set(entry.week, []);
    weeks.get(entry.week).push(entry);
  }
  const hero = next
    ? h('section', { class: 'hero', 'data-testid': 'next-workout' }, [
      h('p', { class: 'eyebrow' }, 'Up next'),
      h('h2', {}, model.entryTitle(next)),
      model.entryFocus(next) ? h('p', { class: 'focus' }, model.entryFocus(next)) : null,
      h('p', { class: 'progress' }, `${progress.done} of ${progress.total} workouts checked off`),
      h('a', { class: 'btn primary wide', id: 'start-workout', href: formatHash(`/day/${next.week}/${next.day}`) }, 'Start'),
    ])
    : h('section', { class: 'hero', 'data-testid': 'next-workout' }, [
      h('p', { class: 'eyebrow' }, 'Up next'),
      h('h2', {}, 'All workouts are checked off'),
      h('p', { class: 'muted' }, 'Rest days stay in the list below.'),
    ]);
  const weekNodes = [...weeks.entries()].map(([week, days]) => {
    const done = days.filter((entry) => model.isComplete(state.logs, entry)).length;
    const details = h('details', { class: 'week' }, [
      h('summary', {}, [
        h('span', {}, `Week ${week}`),
        h('span', { class: 'faint' }, `${done}/${days.length}`),
      ]),
    ]);
    details.open = Boolean(next && next.week === week) || (!next && week === days[0]?.week);
    const links = h('div', { class: 'day-list' });
    for (const entry of days) {
      const complete = model.isComplete(state.logs, entry);
      const progressDay = model.isInProgress(state.logs, entry);
      const title = model.entryTitle(entry);
      const flag = model.entryFlag(entry);
      const session = state.logs.sessions[model.sessionId(entry)];
      const when = session?.date && (complete || progressDay) ? model.formatDisplayDate(session.date) : '';
      links.append(h('a', {
        class: 'day-link',
        href: formatHash(`/day/${entry.week}/${entry.day}`),
        'data-week': entry.week,
        'data-day': entry.day,
        'data-rest': model.isRestEntry(entry) ? 'true' : 'false',
        'data-schedule': model.isScheduleOnly(entry) ? 'true' : 'false',
        'data-flag': flag ? 'true' : 'false',
        'aria-label': `${title}${flag ? `, warning: ${flag}` : ''}${complete ? ', completed' : ''}${progressDay ? ', in progress' : ''}`,
      }, [
        h('span', { class: 'dow' }, (entry.dayOfWeek || '').slice(0, 3)),
        h('span', {}, [
          h('span', { class: 'day-name' }, [
            h('strong', {}, title),
            flag ? h('span', { class: 'flag-mark', 'data-testid': 'flag-mark', 'aria-hidden': 'true' }, '!') : null,
          ]),
          model.entryFocus(entry) ? h('small', {}, model.entryFocus(entry)) : null,
          when ? h('small', {}, when) : null,
          model.isRestEntry(entry) ? h('span', { class: 'pill' }, 'Rest') : null,
          model.isScheduleOnly(entry) ? h('span', { class: 'pill' }, 'Schedule') : null,
          progressDay ? h('span', { class: 'pill progress' }, 'In progress') : null,
        ]),
        h('span', { class: complete ? 'check on' : 'check', 'aria-hidden': 'true' }, complete ? '✓' : ''),
      ]));
    }
    details.append(links);
    return details;
  });
  return h('main', { class: 'screen', 'data-screen': 'home' }, [
    h('h1', { class: 'screen-title' }, 'Lift Log'),
    errorBlock(),
    hero,
    h('div', { class: 'links' }, [
      h('a', { class: 'btn', href: formatHash('/glossary') }, 'Glossary'),
      h('a', { class: 'btn', href: formatHash('/deload') }, 'Deload'),
    ]),
    h('section', { 'aria-label': 'All weeks' }, weekNodes),
    tabbar('program'),
  ]);
}

function loggedExercise(entry, exercise) {
  return state.logs.sessions[model.sessionId(entry)]?.exercises?.[model.normalizeName(exercise.name)] || null;
}

function previousFor(entry, performed) {
  const list = entries();
  const workout = model.entryWorkout(entry);
  const same = model.findPrevious(state.logs, entry, performed, { workout, entries: list });
  if (same) return { previous: same, fallback: false };
  const other = model.findPrevious(state.logs, entry, performed, { entries: list });
  return { previous: other, fallback: Boolean(other) };
}

function exerciseCard(entry, exercise) {
  const info = model.classifyExercise(exercise);
  model.annotateLoggedExercise(state.logs, entry, exercise.name, info);
  const programmed = exercise.name;
  const record = loggedExercise(entry, exercise);
  const performed = record?.name || programmed;
  const logged = record?.sets || [];
  const count = model.visibleSetCount(exercise, logged.length);
  const found = previousFor(entry, performed);
  const previous = found.previous;
  const reps = model.repsArray(exercise);
  const tempo = model.cleanText(exercise.tempo);
  const rest = model.cleanText(exercise.rest);
  const card = h('article', {
    class: 'exercise',
    'data-exercise': model.normalizeName(programmed),
    'data-warmup': info.warmup ? 'true' : 'false',
  });
  const badges = [];
  if (info.warmup) badges.push(h('span', { class: 'badge' }, 'Warm-up'));
  if (info.drop) badges.push(h('span', { class: 'badge warn' }, 'Drop set'));
  if (info.superset) badges.push(h('span', { class: 'badge' }, 'Superset'));
  card.append(
    h('h2', { class: 'ex-title' }, [
      h('button', {
        class: 'ex-name',
        type: 'button',
        'data-action': 'history',
        'data-name': performed,
        'aria-label': `History for ${model.displayName(performed)}`,
      }, model.displayName(performed)),
    ]),
  );
  if (performed !== programmed && model.normalizeName(performed) !== model.normalizeName(programmed)) {
    card.append(h('p', { class: 'meta' }, `Programmed: ${model.displayName(programmed)}`));
  }
  if (badges.length) card.append(h('p', { class: 'badges' }, badges));
  card.append(h('p', { class: 'meta' }, [
    `${model.prescribedSets(exercise)} sets`,
    tempo ? `Tempo ${tempo}` : '',
    rest ? `Rest ${rest}` : '',
  ].filter(Boolean).join(' · ')));
  if (reps.length) card.append(h('ul', { class: 'prescription reps' }, reps.map((line) => h('li', {}, line))));
  if (info.text) card.append(h('p', { class: 'notes' }, info.text));
  const banner = previous
    ? h('p', {
      class: 'last-time',
      'data-testid': 'last-time',
      'data-date': previous.date,
      'data-fallback': found.fallback ? 'true' : 'false',
      'data-workout': previous.workout || '',
    }, found.fallback
      ? `Other workout · ${previous.workout || 'another day'} · ${model.formatDisplayDate(previous.date)}`
      : `Last time · ${model.formatDisplayDate(previous.date)}`)
    : h('p', { class: 'last-time empty', 'data-testid': 'last-time', 'data-fallback': 'false' }, 'No previous log');
  card.append(banner);
  if (previous?.sets?.some((set) => model.cleanText(set.weight) || model.cleanText(set.reps) || (set.pauses || []).some((item) => model.cleanText(item)) || (set.drops || []).length || (set.cluster || []).length)) {
    card.append(h('button', {
      class: 'btn wide',
      type: 'button',
      'data-action': 'same',
      'data-name': programmed,
      'data-performed': performed,
      'data-week': entry.week,
      'data-day': entry.day,
      'data-testid': 'same',
      'aria-label': `Same as last time, ${model.displayName(performed)}`,
    }, 'Same'));
  }
  for (let index = 0; index < count; index += 1) {
    card.append(setBlock(entry, exercise, index, logged[index], previous?.sets?.[index], info));
  }
  const actions = h('div', { class: 'actions' }, [
    h('button', {
      class: 'btn',
      type: 'button',
      'data-action': 'add-set',
      'data-name': programmed,
      'data-week': entry.week,
      'data-day': entry.day,
      'data-prescribed': model.prescribedSets(exercise),
    }, 'Add set'),
    h('button', {
      class: 'btn',
      type: 'button',
      'data-action': 'plates',
      'data-name': programmed,
      'data-performed': performed,
      'data-week': entry.week,
      'data-day': entry.day,
    }, 'Plates'),
  ]);
  if (info.substitutes.length) {
    actions.append(h('button', {
      class: 'btn',
      type: 'button',
      'data-action': 'swap',
      'data-name': programmed,
      'data-performed': performed,
      'data-week': entry.week,
      'data-day': entry.day,
      'aria-label': `Swap ${model.displayName(programmed)}`,
    }, 'Swap'));
  }
  if (logged.length > model.prescribedSets(exercise)) {
    actions.append(h('button', {
      class: 'btn ghost',
      type: 'button',
      'data-action': 'remove-set',
      'data-name': programmed,
      'data-week': entry.week,
      'data-day': entry.day,
      'data-prescribed': model.prescribedSets(exercise),
    }, 'Remove extra set'));
  }
  card.append(actions);
  const note = h('textarea', {
    'aria-label': `Note for ${model.displayName(performed)}`,
    'data-field': 'exercise-note',
    'data-name': programmed,
    'data-week': entry.week,
    'data-day': entry.day,
    rows: '2',
  });
  note.value = record?.note || '';
  const noteBlock = h('details', { class: 'note-block' }, [
    h('summary', {}, 'Exercise note'),
    note,
  ]);
  if (record?.note) noteBlock.open = true;
  card.append(noteBlock);
  return card;
}

function logInput(entry, exercise, index, field, label, value, placeholder, part, partIndex) {
  const props = {
    type: 'text',
    autocomplete: 'off',
    autocapitalize: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    'aria-label': label,
    placeholder: placeholder || false,
    'data-field': field,
    'data-index': index,
    'data-name': exercise.name,
    'data-week': entry.week,
    'data-day': entry.day,
  };
  if (part) {
    props['data-part'] = part;
    props['data-part-index'] = partIndex;
  }
  const input = h('input', props);
  input.value = value || '';
  return input;
}

function setBlock(entry, exercise, index, loggedSet = { weight: '', reps: '' }, prevSet, info) {
  const name = model.displayName(exercise.name);
  const unit = state.prefs.unit;
  const line = model.setLine(exercise, index);
  const label = model.repForSet(exercise, index);
  const split = model.clusterSplit(line);
  const dropCount = Math.max(model.dropExtraCount(line), (loggedSet.drops || []).length);
  const pausePreset = model.isRestPauseLine(line);
  const pauseCount = Math.max(pausePreset ? 1 : 0, (loggedSet.pauses || []).length);
  const clusterCount = Math.max(split?.count || 0, (loggedSet.cluster || []).length);
  const step = model.weightStep(unit);
  const performedText = prevSet ? model.formatPerformed(prevSet, unit) : '';
  const kids = [
    h('div', { class: 'set-label' }, [
      h('span', {}, info.dropSetIndex === index ? `Set ${index + 1} · Drop` : `Set ${index + 1}`),
      label && !split ? h('span', { class: 'rep-label' }, label) : null,
    ]),
  ];
  if (!clusterCount || performedText) {
    kids.push(h('p', { class: 'prev', 'data-testid': 'prev-set' }, [
      h('span', {}, 'Last '),
      h('strong', {}, performedText || '—'),
    ]));
  }
  const pair = (field, aria, value, placeholder, part, partIndex, withRepsDone) => {
    const input = logInput(entry, exercise, index, field, aria, value, placeholder, part, partIndex);
    const row = [
      stepButton('−', field, field === 'weight' ? -step : -1, index, exercise, entry, field === 'weight' ? 'Decrease weight' : 'Decrease reps', part, partIndex),
      input,
    ];
    if (field === 'weight') row.push(h('span', { class: 'unit' }, unit));
    row.push(stepButton('+', field, field === 'weight' ? step : 1, index, exercise, entry, field === 'weight' ? 'Increase weight' : 'Increase reps', part, partIndex));
    if (withRepsDone) {
      row.push(h('button', {
        class: 'set-done',
        type: 'button',
        'data-action': 'toggle-set',
        'data-index': index,
        'data-name': exercise.name,
        'data-week': entry.week,
        'data-day': entry.day,
        'aria-pressed': loggedSet?.done ? 'true' : 'false',
        'aria-label': `${loggedSet?.done ? 'Completed' : 'Mark'} set ${index + 1} done, ${name}`,
      }, 'Done'));
    }
    return h('div', { class: 'stepper' }, row);
  };
  if (clusterCount) {
    for (let clusterIndex = 0; clusterIndex < clusterCount; clusterIndex += 1) {
      const stored = loggedSet.cluster?.[clusterIndex];
      const inherited = clusterIndex === 0 && !Array.isArray(loggedSet.cluster);
      const weightValue = stored?.weight || (inherited ? (loggedSet.weight || '') : '');
      const repsValue = stored?.reps || (inherited ? (loggedSet.reps || '') : '');
      const previousRow = prevSet?.cluster?.[clusterIndex];
      const previousText = previousRow ? model.formatPerformed(previousRow, unit) : '';
      kids.push(h('div', { class: 'sub-row', 'data-testid': 'cluster-row', 'data-cluster-index': clusterIndex }, [
        h('div', { class: 'set-label' }, [
          h('span', {}, `Cluster ${clusterIndex + 1}`),
          h('span', { class: 'rep-label' }, split?.reps || (previousText ? previousRow.reps : '') || ''),
        ]),
        previousText ? h('p', { class: 'prev', 'data-testid': 'cluster-last' }, [
          h('span', {}, 'Last '),
          h('strong', {}, previousText),
        ]) : null,
        pair('weight', `Cluster ${clusterIndex + 1} weight, set ${index + 1}, ${name}`, weightValue, model.displayWeight(previousRow, unit), 'cluster', clusterIndex, false),
        pair('reps', `Cluster ${clusterIndex + 1} reps, set ${index + 1}, ${name}`, repsValue, model.cleanText(previousRow?.reps) || split?.reps || '', 'cluster', clusterIndex, false),
      ]));
    }
    kids.push(h('button', {
      class: 'set-done',
      type: 'button',
      'data-action': 'toggle-set',
      'data-index': index,
      'data-name': exercise.name,
      'data-week': entry.week,
      'data-day': entry.day,
      'aria-pressed': loggedSet?.done ? 'true' : 'false',
      'aria-label': `${loggedSet?.done ? 'Completed' : 'Mark'} set ${index + 1} done, ${name}`,
    }, 'Done'));
  } else {
    kids.push(pair(
      'weight',
      `Weight, set ${index + 1}, ${name}`,
      model.displayWeight(loggedSet, unit),
      model.displayWeight(prevSet, unit),
      '',
      0,
      false,
    ));
    kids.push(pair(
      'reps',
      `Reps, set ${index + 1}, ${name}`,
      loggedSet?.reps || '',
      model.cleanText(prevSet?.reps),
      '',
      0,
      true,
    ));
  }
  for (let pauseIndex = 0; pauseIndex < pauseCount; pauseIndex += 1) {
    const value = loggedSet.pauses?.[pauseIndex] || '';
    const previousPause = model.cleanText(prevSet?.pauses?.[pauseIndex]);
    kids.push(h('div', { class: 'sub-row', 'data-testid': 'pause-row', 'data-pause-index': pauseIndex }, [
      h('div', { class: 'set-label' }, [h('span', {}, pauseIndex === 0 ? 'After pause' : `After pause ${pauseIndex + 1}`)]),
      previousPause ? h('p', { class: 'prev' }, [h('span', {}, 'Last '), h('strong', {}, previousPause)]) : null,
      pair('reps', `After pause ${pauseIndex + 1}, set ${index + 1}, ${name}`, value, previousPause, 'pause', pauseIndex, false),
    ]));
  }
  if (pausePreset || pauseCount) {
    kids.push(h('button', {
      class: 'btn',
      type: 'button',
      'data-action': 'add-pause',
      'data-index': index,
      'data-name': exercise.name,
      'data-week': entry.week,
      'data-day': entry.day,
    }, '+ pause'));
  }
  for (let dropIndex = 0; dropIndex < dropCount; dropIndex += 1) {
    const stored = loggedSet.drops?.[dropIndex] || {};
    const previousRow = prevSet?.drops?.[dropIndex];
    const previousText = previousRow ? model.formatPerformed(previousRow, unit) : '';
    kids.push(h('div', { class: 'sub-row', 'data-testid': 'drop-row', 'data-drop-index': dropIndex }, [
      h('div', { class: 'set-label' }, [h('span', {}, `Drop ${dropIndex + 1}`)]),
      previousText ? h('p', { class: 'prev', 'data-testid': 'drop-last' }, [
        h('span', {}, 'Last '),
        h('strong', {}, previousText),
      ]) : null,
      pair('weight', `Drop ${dropIndex + 1} weight, set ${index + 1}, ${name}`, stored.weight || '', model.displayWeight(previousRow, unit), 'drop', dropIndex, false),
      pair('reps', `Drop ${dropIndex + 1} reps, set ${index + 1}, ${name}`, stored.reps || '', model.cleanText(previousRow?.reps), 'drop', dropIndex, false),
    ]));
  }
  if (state.prefs.rpe && !clusterCount) {
    const rpe = logInput(entry, exercise, index, 'rpe', `RPE, set ${index + 1}, ${name}`, loggedSet?.rpe || '', 'RPE', '', 0);
    kids.push(h('div', { class: 'stepper' }, [
      h('span', { class: 'unit' }, 'RPE'),
      rpe,
    ]));
  }
  return h('div', { class: 'set-block', 'data-set-index': index }, kids);
}

function stepButton(symbol, field, delta, index, exercise, entry, label, part, partIndex) {
  const props = {
    class: 'step',
    type: 'button',
    'data-step': delta,
    'data-field': field,
    'data-index': index,
    'data-name': exercise.name,
    'data-week': entry.week,
    'data-day': entry.day,
    'aria-label': `${label}${part === 'cluster' ? `, Cluster ${Number(partIndex) + 1}` : ''}${part === 'drop' ? `, Drop ${Number(partIndex) + 1}` : ''}${part === 'pause' ? `, After pause ${Number(partIndex) + 1}` : ''}, set ${index + 1}, ${model.displayName(exercise.name)}`,
  };
  if (part) {
    props['data-part'] = part;
    props['data-part-index'] = partIndex;
  }
  return h('button', props, symbol);
}

function renderDay(route) {
  const entry = findEntry(route.week, route.day);
  if (!entry) {
    document.title = 'Day · Lift Log';
    return h('main', { class: 'screen', 'data-screen': 'day' }, [
      h('h1', {}, 'That day is not in the program.'),
      h('a', { class: 'btn', href: formatHash('/program') }, 'Program'),
      tabbar('train'),
    ]);
  }
  const title = model.entryTitle(entry);
  document.title = `${title} · Lift Log`;
  const session = state.logs.sessions[model.sessionId(entry)] || null;
  const complete = session?.completed === true;
  const dateInput = h('input', {
    type: 'date',
    'aria-label': 'Performed date',
    'data-field': 'date',
    'data-week': entry.week,
    'data-day': entry.day,
  });
  dateInput.value = session?.date || model.isoDate();
  const page = model.entryPage(entry);
  const pageNote = entry.source === 'day' ? model.cleanText(entry.record.pageNote) : '';
  const footerNote = entry.source === 'day' ? model.cleanText(entry.record.footerNote) : '';
  const flag = model.entryFlag(entry);
  const classes = ['screen', 'with-dock'];
  const children = [
    h('header', { class: 'nav' }, [
      h('a', { class: 'nav-back', href: formatHash('/program') }, 'Program'),
    ]),
    h('p', { class: 'eyebrow' }, entry.dayOfWeek || `Day ${entry.day}`),
    h('h1', { class: 'screen-title', id: 'day-title' }, title),
    flag ? h('p', { class: 'day-flag', 'data-testid': 'day-flag' }, flag) : null,
    model.entryFocus(entry) ? h('p', { class: 'focus' }, model.entryFocus(entry)) : null,
    h('p', { class: 'meta' }, [page != null ? `Page ${page}` : '', entry.dayOfWeek || ''].filter(Boolean).join(' · ')),
    errorBlock(),
    h('label', { class: 'field-label' }, ['Performed', dateInput]),
    h('p', { class: 'save-state', id: 'save-state', 'aria-live': 'polite' }, ''),
  ];
  const dayNote = h('textarea', {
    'aria-label': 'Note for this day',
    'data-field': 'day-note',
    'data-week': entry.week,
    'data-day': entry.day,
    rows: '2',
  });
  dayNote.value = session?.note || '';
  const dayNoteBlock = h('details', { class: 'note-block' }, [h('summary', {}, 'Day note'), dayNote]);
  if (session?.note) dayNoteBlock.open = true;
  if (pageNote) children.push(h('section', { class: 'callout', 'data-testid': 'page-note' }, [h('p', {}, pageNote)]));
  if (model.isRestEntry(entry)) {
    const lines = model.restLines(entry);
    children.push(h('section', { class: 'rest-copy card', 'data-testid': 'rest-text' }, (
      lines.length ? lines.map((line) => h('p', {}, line)) : [h('p', { class: 'muted' }, 'Rest day.')]
    )));
  } else if (model.isScheduleOnly(entry)) {
    const deload = model.deloadView(state.program);
    children.push(h('section', { class: 'deload-copy card', 'data-testid': 'schedule-deload' }, [
      h('p', { class: 'eyebrow' }, deload.title || 'Deload'),
      deload.page != null ? h('p', { class: 'meta' }, `Page ${deload.page}`) : null,
      ...(deload.blocks.length ? deload.blocks.map((block) => h('p', {}, block)) : [h('p', { class: 'muted' }, 'No deload text in this program.')]),
    ]));
  } else {
    const exercises = entry.record.exercises || [];
    const groups = [];
    for (let i = 0; i < exercises.length; i += 1) {
      const info = model.classifyExercise(exercises[i]);
      const nextInfo = exercises[i + 1] ? model.classifyExercise(exercises[i + 1]) : null;
      if (info.superset && nextInfo?.superset) {
        groups.push([exercises[i], exercises[i + 1]]);
        i += 1;
      } else groups.push([exercises[i]]);
    }
    if (!exercises.length) children.push(h('p', { class: 'muted' }, 'No exercises on this day.'));
    for (const group of groups) {
      const cards = group.map((exercise) => exerciseCard(entry, exercise));
      if (group.length > 1) {
        children.push(h('section', { class: 'superset', 'aria-label': 'Superset' }, [
          h('p', { class: 'badge' }, 'Superset'),
          ...cards,
        ]));
      } else children.push(cards[0]);
    }
  }
  children.push(dayNoteBlock);
  if (footerNote) children.push(h('section', { class: 'callout', 'data-testid': 'footer-note' }, [h('p', {}, footerNote)]));
  const main = h('main', {
    class: classes.join(' '),
    'data-screen': 'day',
    'data-week': entry.week,
    'data-day': entry.day,
  }, children);
  main.append(h('div', { class: 'dock' }, [
    h('button', {
      class: 'btn primary wide',
      type: 'button',
      id: 'toggle-complete',
      'data-action': 'toggle-complete',
      'data-week': entry.week,
      'data-day': entry.day,
      'aria-pressed': complete ? 'true' : 'false',
    }, complete ? 'Completed · Undo' : 'Mark day complete'),
  ]));
  main.append(tabbar('train'));
  if (state.sheet) main.append(sheetView(entry));
  return main;
}

function renderGlossary() {
  document.title = 'Glossary · Lift Log';
  const items = model.glossaryEntries(state.program);
  return h('main', { class: 'screen glossary', 'data-screen': 'glossary' }, [
    h('a', { class: 'nav-back', href: formatHash('/program') }, 'Program'),
    h('h1', { class: 'screen-title' }, 'Glossary'),
    items.length
      ? h('div', { class: 'stack' }, items.map((item) => h('article', { class: 'card' }, [
        h('h2', {}, item.term),
        h('p', {}, item.text),
      ])))
      : h('p', { class: 'muted' }, 'No glossary in this program.'),
    tabbar('program'),
  ]);
}

function renderDeload() {
  document.title = 'Deload · Lift Log';
  const deload = model.deloadView(state.program);
  return h('main', { class: 'screen', 'data-screen': 'deload' }, [
    h('a', { class: 'nav-back', href: formatHash('/program') }, 'Program'),
    h('h1', { class: 'screen-title' }, deload.title || 'Deload'),
    deload.page != null ? h('p', { class: 'meta' }, `Page ${deload.page}`) : null,
    deload.blocks.length
      ? h('section', { class: 'card' }, deload.blocks.map((block) => h('p', {}, block)))
      : h('p', { class: 'muted' }, 'No deload text in this program.'),
    tabbar('program'),
  ]);
}

function logLine() {
  const count = model.sessionCount(state.logs);
  const latest = model.latestLogDate(state.logs);
  const when = latest ? model.formatDisplayDate(latest) : 'no date';
  return `Logs on this device: ${count} sessions, last on ${when}`;
}

function cloudBackupSection() {
  const status = sync.cloudStatus({
    configured: cloudConfigured(),
    online: navigator.onLine !== false,
  });
  const last = state.lastBackupAt
    ? `Last backup ${model.formatDisplayDate(state.lastBackupAt.slice(0, 10)) || state.lastBackupAt}`
    : 'No cloud backup yet';
  const pending = sync.readPending(localStorage) ? 'A backup is waiting to send.' : '';
  return h('section', { class: 'card stack', 'data-testid': 'cloud-backup' }, [
    h('h2', {}, 'Cloud Backup'),
    h('p', { 'data-testid': 'cloud-status' }, status),
    h('p', { class: 'small muted', 'data-testid': 'cloud-last' }, last),
    pending ? h('p', { class: 'small muted', 'data-testid': 'cloud-pending' }, pending) : null,
    state.syncNotice ? h('p', { class: 'small', 'data-testid': 'cloud-notice' }, state.syncNotice) : null,
    h('button', {
      class: 'btn primary wide',
      type: 'button',
      'data-action': 'backup-now',
      disabled: !cloudConfigured() || state.cloudBusy,
    }, 'Back up now'),
    h('button', {
      class: 'btn wide',
      type: 'button',
      'data-action': 'restore-cloud',
      disabled: !cloudConfigured() || state.cloudBusy,
    }, 'Restore from cloud'),
  ]);
}

function renderTransfer() {
  document.title = 'Backup & transfer · Lift Log';
  const box = h('textarea', {
    id: 'transfer-text',
    'data-testid': 'transfer-text',
    'aria-label': 'Paste backup text',
    spellcheck: 'false',
    rows: '8',
  });
  box.value = state.transferDraft;
  return h('main', { class: 'screen', 'data-screen': 'transfer' }, [
    h('a', { class: 'nav-back', href: formatHash('/settings') }, 'Settings'),
    h('h1', { class: 'screen-title' }, 'Backup & transfer'),
    h('p', {}, 'Copy in Brave, then open the home-screen icon and paste. Import adds logs. It never replaces them.'),
    h('p', { 'data-testid': 'log-count' }, logLine()),
    errorBlock(),
    state.restoreNotice ? h('p', { class: 'alert', role: 'status', 'data-testid': 'restore-notice' }, state.restoreNotice) : null,
    state.transferSummary ? h('p', { class: 'alert', role: 'status', 'data-testid': 'transfer-summary' }, state.transferSummary) : null,
    state.transferNote ? h('p', { class: 'muted', 'data-testid': 'transfer-note' }, state.transferNote) : null,
    cloudBackupSection(),
    h('button', { class: 'btn primary wide', type: 'button', 'data-action': 'copy-backup' }, 'Copy backup'),
    h('button', { class: 'btn wide', type: 'button', 'data-action': 'paste-backup' }, 'Paste backup'),
    state.showTransferBox ? h('label', { class: 'field-label' }, ['Paste backup text', box]) : null,
    state.showTransferBox ? h('button', { class: 'btn primary wide', type: 'button', 'data-action': 'apply-transfer-text' }, 'Restore pasted backup') : null,
    h('button', { class: 'btn ghost wide', type: 'button', 'data-action': 'dismiss-transfer' }, 'Not now'),
    h('p', { class: 'small muted' }, 'Download backup in Settings still saves a JSON file if copy does not work. Restore backup merges that file.'),
    tabbar('settings'),
  ]);
}

function renderSettings() {
  document.title = 'Settings · Lift Log';
  const backup = h('input', { id: 'backup-file', type: 'file', accept: 'application/json,.json', 'aria-label': 'Choose backup JSON' });
  const programFile = h('input', { id: 'program-file', type: 'file', accept: 'application/json,.json', 'aria-label': 'Choose a program JSON file' });
  const paste = h('textarea', { id: 'paste-json', 'aria-label': 'Paste program JSON', spellcheck: 'false' });
  paste.value = state.draft;
  return h('main', { class: 'screen settings', 'data-screen': 'settings' }, [
    h('h1', { class: 'screen-title' }, 'Settings'),
    errorBlock(),
    h('section', { class: 'card stack' }, [
      h('h2', {}, 'Units'),
      h('div', { class: 'segmented', role: 'group', 'aria-label': 'Weight unit' }, [
        h('button', { type: 'button', 'data-action': 'unit', 'data-unit': 'lb', 'aria-pressed': state.prefs.unit === 'lb' ? 'true' : 'false' }, 'lb'),
        h('button', { type: 'button', 'data-action': 'unit', 'data-unit': 'kg', 'aria-pressed': state.prefs.unit === 'kg' ? 'true' : 'false' }, 'kg'),
      ]),
      h('button', {
        class: 'switch-row',
        type: 'button',
        role: 'switch',
        'aria-checked': state.prefs.rpe ? 'true' : 'false',
        'data-action': 'toggle-rpe',
      }, [h('span', {}, 'Log RPE'), h('span', { class: 'switch', 'aria-hidden': 'true' })]),
      h('p', { class: 'small muted' }, 'Off by default, so a set stays one tap. Turn it on when you want RPE on each set.'),
    ]),
    h('section', { class: 'card stack' }, [
      h('h2', {}, 'Logs on this device'),
      h('p', { 'data-testid': 'log-count' }, logLine()),
      h('a', { class: 'btn primary wide', href: formatHash('/transfer') }, 'Backup & transfer'),
    ]),
    h('section', { class: 'card stack' }, [
      h('h2', {}, 'Export'),
      h('p', { class: 'small muted' }, 'CSV columns: date, week, day, workout, exercise, set, weight, reps, completed_day. The JSON backup also keeps notes, RPE, and units.'),
      h('button', { class: 'btn primary wide', type: 'button', id: 'export-csv', 'data-action': 'export-csv' }, 'Download CSV'),
      h('button', { class: 'btn wide', type: 'button', id: 'share-csv', 'data-action': 'share-csv' }, 'Share CSV'),
      h('button', { class: 'btn wide', type: 'button', id: 'export-json', 'data-action': 'export-json' }, 'Download backup'),
    ]),
    h('section', { class: 'card stack' }, [
      h('h2', {}, 'Restore'),
      h('p', { class: 'small muted' }, 'Restore backup merges into the logs on this phone. It does not replace them. Download backup still saves a JSON file.'),
      h('label', { class: 'btn wide file-btn' }, [backup, 'Restore backup']),
    ]),
    h('section', { class: 'card stack' }, [
      h('h2', {}, 'Home Screen'),
      h('p', { class: 'small muted' }, 'In Safari, open your personal link, tap Share, then Add to Home Screen. The program loads into the Home Screen app the first time you open the icon.'),
    ]),
    h('details', { class: 'card', 'data-testid': 'advanced' }, [
      h('summary', {}, 'Advanced'),
      h('div', { class: 'stack' }, [
        h('p', { class: 'small muted' }, state.program ? model.programLabel(state.program) : 'No program on this phone yet.'),
        h('p', { class: 'small muted' }, 'Replacing the program keeps the sets already logged on this phone.'),
        h('label', { class: 'btn wide file-btn' }, [programFile, 'Choose a program file']),
        paste,
        h('button', { class: 'btn wide', type: 'button', 'data-action': 'paste-program' }, 'Load pasted JSON'),
      ]),
    ]),
    h('p', { class: 'small muted' }, 'Lift Log does not create an account or send analytics. Cloud backup uses your private GitHub copy when it is configured.'),
    tabbar('settings'),
  ]);
}

function sheetView(entry) {
  const sheet = state.sheet;
  if (!sheet) return null;
  let body = [];
  let title = '';
  if (sheet.kind === 'history') {
    title = model.displayName(sheet.name);
    const series = model.historySeries(state.logs, sheet.name);
    const best = model.bestEffort(state.logs, sheet.name);
    const warmup = sheet.warmup === true;
    body = [
      warmup ? h('p', {}, 'Warm-up sets stay out of PRs.') : null,
      best ? h('p', { class: 'meta' }, [
        best.e1rm ? `Est. 1RM ${model.convertWeight(best.e1rm, best.unit, state.prefs.unit)} ${state.prefs.unit}` : `Best set ${model.formatPerformed(best, state.prefs.unit)}`,
        model.formatDisplayDate(best.date),
      ].filter(Boolean).join(' · ')) : null,
      series.length ? historyChart(series) : null,
      series.length ? historyTable(series) : h('p', { class: 'muted' }, warmup ? 'No working sets yet.' : 'No working sets logged yet.'),
    ];
  } else if (sheet.kind === 'plates') {
    title = 'Plates per side';
    const lead = model.leadingNumber(sheet.weight);
    const plan = lead
      ? model.platePlan(lead.value, state.prefs.unit)
      : { empty: !model.cleanText(sheet.weight), unparsed: Boolean(model.cleanText(sheet.weight)), underBar: false, perSide: [], remainder: 0, bar: state.prefs.unit === 'kg' ? 20 : 45, unit: state.prefs.unit };
    body = [
      h('p', { class: 'meta' }, model.cleanText(sheet.weight) ? String(sheet.weight) : 'Enter a weight first.'),
      plan.unparsed ? h('p', {}, 'No leading number to split into plates.') : null,
      plan.empty ? h('p', {}, 'Enter a weight, then open Plates.') : null,
      plan.underBar ? h('p', {}, `Under a ${plan.bar} ${plan.unit} bar.`) : null,
      lead && !plan.underBar ? h('p', {}, `${plan.bar} ${plan.unit} bar`) : null,
      lead && !plan.underBar ? h('div', { class: 'plates' }, plan.perSide.length
        ? plan.perSide.map((plate) => h('span', { class: 'plate' }, String(plate)))
        : [h('span', {}, 'Bar only')]) : null,
      plan.remainder ? h('p', {}, `${plan.remainder} ${plan.unit} left over per side.`) : null,
    ];
  } else if (sheet.kind === 'swap') {
    title = 'Swap exercise';
    const options = [sheet.programmed, ...sheet.options.filter((option) => model.normalizeName(option) !== model.normalizeName(sheet.programmed))];
    body = [
      h('div', { class: 'sheet-list' }, options.map((option) => h('button', {
        class: 'sheet-option',
        type: 'button',
        'data-action': 'choose-swap',
        'data-name': sheet.programmed,
        'data-choice': option,
        'data-week': entry?.week,
        'data-day': entry?.day,
        'aria-pressed': model.normalizeName(option) === model.normalizeName(sheet.performed) ? 'true' : 'false',
      }, model.displayName(option)))),
    ];
  }
  return h('dialog', { class: 'sheet', 'data-testid': `${sheet.kind}-sheet`, 'aria-labelledby': 'sheet-title' }, [
    h('div', { class: 'grabber', 'aria-hidden': 'true' }),
    h('h2', { id: 'sheet-title' }, title),
    ...body,
    h('button', { class: 'btn primary wide', type: 'button', 'data-action': 'close-sheet' }, 'Done'),
  ]);
}

function historyChart(series) {
  const values = series.map((point) => Number(model.convertWeight(point.best?.weight || 0, point.best?.unit || 'lb', state.prefs.unit)) || 0);
  const max = Math.max(...values, 1);
  const width = 320;
  const height = 96;
  const gap = values.length > 1 ? 8 : 0;
  const barW = Math.min(28, Math.max(8, (width - gap * (values.length - 1)) / values.length));
  const offset = (width - (values.length * barW + gap * Math.max(0, values.length - 1))) / 2;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'chart');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('aria-hidden', 'true');
  values.forEach((value, index) => {
    const barH = Math.max(4, (value / max) * (height - 8));
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', String(offset + index * (barW + gap)));
    rect.setAttribute('y', String(height - barH));
    rect.setAttribute('width', String(barW));
    rect.setAttribute('height', String(barH));
    rect.setAttribute('rx', '3');
    svg.append(rect);
  });
  return svg;
}

function historyTable(series) {
  return h('div', { class: 'stack' }, series.slice().reverse().map((point) => {
    const sets = point.sets.filter((set) => set.filled && !set.drop)
      .map((set) => model.formatPerformed(set, state.prefs.unit))
      .filter(Boolean)
      .join(', ');
    const estimate = point.best?.e1rm
      ? `Est. 1RM ${model.convertWeight(point.best.e1rm, point.best.unit, state.prefs.unit)} ${state.prefs.unit}`
      : '';
    return h('article', { class: 'card' }, [
      h('h3', { class: 'meta' }, model.formatDisplayDate(point.date)),
      h('p', {}, sets || '—'),
      estimate ? h('p', { class: 'meta' }, estimate) : null,
    ]);
  }));
}

function render() {
  const route = currentRoute();
  const routeKey = `${route.name}:${route.week || ''}:${route.day || ''}`;
  if (shownRoute && shownRoute !== routeKey) state.error = '';
  const focus = routeKey !== lastFocused;
  shownRoute = routeKey;
  lastFocused = routeKey;
  let view;
  try {
    if (!state.program && route.name !== 'settings' && route.name !== 'transfer') view = renderEmpty();
    else if (route.name === 'transfer') view = renderTransfer();
    else if (route.name === 'train') {
      if (state.program) {
        const next = model.nextUp(entries(), state.logs);
        if (next && replaceHash(`/day/${next.week}/${next.day}`)) return;
        if (!next && replaceHash('/program')) return;
      }
      view = renderEmpty();
    } else if (route.name === 'program') view = renderProgram();
    else if (route.name === 'day') view = renderDay(route);
    else if (route.name === 'glossary') view = renderGlossary();
    else if (route.name === 'deload') view = renderDeload();
    else view = renderSettings();
  } catch (error) {
    console.error(error);
    view = h('main', { class: 'screen', 'data-screen': 'empty' }, [
      h('h1', { class: 'screen-title' }, 'Lift Log'),
      h('p', { class: 'alert', role: 'alert' }, 'Lift Log hit a problem and recovered. Your logs are still on this phone.'),
    ]);
  }
  app.replaceChildren(view);
  const dialog = app.querySelector('dialog.sheet');
  if (dialog && !dialog.open) {
    try { dialog.showModal(); } catch { /* the dialog was already removed */ }
  }
  if (focus) window.scrollTo(0, 0);
  if (focus && !dialog) {
    const heading = app.querySelector('h1, h2');
    if (heading) {
      heading.setAttribute('tabindex', '-1');
      heading.focus({ preventScroll: true });
    }
  }
}

function entryFrom(node) {
  return findEntry(Number(node.dataset.week), Number(node.dataset.day));
}

function onSetEdit(input, value) {
  const entry = entryFrom(input);
  if (!entry) return;
  if (input.dataset.part) {
    model.setLoggedPart(
      state.logs,
      entry,
      input.dataset.name,
      Number(input.dataset.index),
      input.dataset.part,
      Number(input.dataset.partIndex),
      input.dataset.field,
      value,
      Date.now(),
      state.prefs.unit,
    );
  } else {
    model.setLoggedSet(
      state.logs,
      entry,
      input.dataset.name,
      Number(input.dataset.index),
      input.dataset.field,
      value,
      Date.now(),
      state.prefs.unit,
    );
  }
  remember();
  maybeSyncCompletedEdit(entry);
}

function weightForPlates(entry, programmed, performed) {
  const sets = loggedExercise(entry, { name: programmed })?.sets || [];
  const filled = sets.find((set) => model.cleanText(set.weight));
  if (filled) return model.displayWeight(filled, state.prefs.unit);
  const previous = previousFor(entry, performed || programmed).previous;
  const prev = previous?.sets?.find((set) => model.cleanText(set.weight));
  return prev ? model.displayWeight(prev, state.prefs.unit) : '';
}

async function readTextFile(file) {
  return (await file.text()).replace(/^\uFEFF/, '');
}

async function ingestProgramText(text, replacing) {
  let data;
  try { data = JSON.parse(String(text).trim()); }
  catch {
    state.error = 'That is not valid JSON.';
    render();
    return;
  }
  try { model.validateProgram(data); }
  catch (error) {
    state.error = error.message || 'That program could not be read.';
    render();
    return;
  }
  if (replacing && state.program && !window.confirm('Replace the program stored on this phone? Your logged sets are kept.')) return;
  state.program = data;
  state.error = '';
  state.unlockError = '';
  state.draft = '';
  try { persist(); }
  catch {
    state.error = 'Could not save on this phone (storage is blocked or full).';
    render();
    return;
  }
  const next = model.nextUp(entries(), state.logs);
  go(next ? `/day/${next.week}/${next.day}` : '/program');
}

function download(filename, text, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function exportPayload() {
  return {
    kind: 'lift-log-backup',
    version: 2,
    exportedAt: new Date().toISOString(),
    program: state.program,
    logs: state.logs,
    prefs: state.prefs,
  };
}

async function shareCsv() {
  const csv = model.buildCsv(entries(), state.logs);
  const name = `lift-log-${model.isoDate()}.csv`;
  const file = new File([csv], name, { type: 'text/csv' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Lift log' });
      return;
    }
  } catch (error) {
    if (error && error.name === 'AbortError') return;
  }
  download(name, csv, 'text/csv');
}

async function loadEnvelope() {
  // Tests inject the ciphertext because a controlling service worker on WebKit
  // serves site/program.enc.json from its own cache, which route mocks cannot replace.
  const injected = window.__LIFTLOG_ENVELOPE__;
  if (injected && typeof injected === 'object' && injected.ct) return injected;
  let response;
  try {
    response = await fetch('./program.enc.json');
  } catch {
    if (!state.program) state.unlockError = FETCH_ERROR;
    return null;
  }
  if (!response.ok) {
    if (!state.program) state.unlockError = FETCH_ERROR;
    return null;
  }
  try {
    return await response.json();
  } catch {
    if (!state.program) state.unlockError = FETCH_ERROR;
    return null;
  }
}

async function unlock(key) {
  const envelope = await loadEnvelope();
  if (!envelope) return Boolean(state.program);
  try {
    const program = await decryptProgram(envelope, key);
    model.validateProgram(program);
    state.program = program;
    state.unlockError = '';
    state.error = '';
    persist();
    return true;
  } catch {
    if (!state.program) state.unlockError = KEY_ERROR;
    return Boolean(state.program);
  }
}

function notifyInstallKey(key) {
  if (!('serviceWorker' in navigator) || !/^[A-Za-z0-9_-]{43}$/.test(key)) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 1500);
    navigator.serviceWorker.ready.then((reg) => {
      const worker = reg.active;
      if (!worker) {
        clearTimeout(timer);
        resolve();
        return;
      }
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        clearTimeout(timer);
        resolve();
      };
      worker.postMessage({ type: 'install-key', key }, [channel.port2]);
    }).catch(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function prepareInstall(key) {
  if (!('serviceWorker' in navigator)) return 'ready';
  const had = !!navigator.serviceWorker.controller;
  try {
    await navigator.serviceWorker.register('./sw.js');
    await notifyInstallKey(key);
  } catch {
    return 'ready';
  }
  let reloaded = false;
  try { reloaded = sessionStorage.getItem('liftlog.reloadedForInstall') === '1'; }
  catch { reloaded = true; }
  if (!had && !reloaded) {
    try { sessionStorage.setItem('liftlog.reloadedForInstall', '1'); }
    catch { return 'ready'; }
    location.reload();
    return 'reloading';
  }
  return 'ready';
}

function exerciseByName(entry, name) {
  return (entry?.record?.exercises || []).find((exercise) => exercise.name === name)
    || (entry?.record?.exercises || []).find((exercise) => model.normalizeName(exercise.name) === model.normalizeName(name));
}

app.addEventListener('input', (event) => {
  const target = event.target;
  if (target.id === 'paste-json') {
    state.draft = target.value;
    return;
  }
  if (target.id === 'transfer-text') {
    state.transferDraft = target.value;
    return;
  }
  if (target.dataset.field === 'weight' || target.dataset.field === 'reps' || target.dataset.field === 'rpe') {
    onSetEdit(target, target.value);
  }
  if (target.dataset.field === 'day-note') {
    const entry = entryFrom(target);
    if (!entry) return;
    model.setDayNote(state.logs, entry, target.value);
    remember();
    maybeSyncCompletedEdit(entry);
  }
  if (target.dataset.field === 'exercise-note') {
    const entry = entryFrom(target);
    if (!entry) return;
    model.setExerciseNote(state.logs, entry, target.dataset.name, target.value);
    remember();
    maybeSyncCompletedEdit(entry);
  }
});

app.addEventListener('change', async (event) => {
  const target = event.target;
  if (target.id === 'program-file' && target.files?.[0]) {
    const text = await readTextFile(target.files[0]);
    target.value = '';
    await ingestProgramText(text, Boolean(state.program));
    return;
  }
  if (target.id === 'backup-file' && target.files?.[0]) {
    const text = await readTextFile(target.files[0]);
    target.value = '';
    let data;
    try { data = JSON.parse(text.trim()); }
    catch {
      state.error = 'That backup is not valid JSON.';
      render();
      return;
    }
    let parsed;
    try { parsed = model.parseBackup(data); }
    catch (error) {
      state.error = error.message || 'That backup could not be read.';
      render();
      return;
    }
    applyImportedBackup(parsed);
    return;
  }
  if (target.dataset.field === 'date') {
    const entry = entryFrom(target);
    if (!entry) return;
    model.setSessionDate(state.logs, entry, target.value);
    remember();
    maybeSyncCompletedEdit(entry);
    render();
  }
});

app.addEventListener('click', async (event) => {
  const dialog = event.target.closest('dialog.sheet');
  if (dialog && event.target === dialog) {
    state.sheet = null;
    render();
    return;
  }
  const step = event.target.closest('[data-step]');
  if (step) {
    const field = step.dataset.field;
    const candidates = app.querySelectorAll(
      `input[data-field="${field}"][data-index="${step.dataset.index}"][data-week="${step.dataset.week}"][data-day="${step.dataset.day}"]`,
    );
    const input = [...candidates].find((item) => item.dataset.name === step.dataset.name
      && (item.dataset.part || '') === (step.dataset.part || '')
      && String(item.dataset.partIndex || '') === String(step.dataset.partIndex || ''));
    if (!input) return;
    const next = field === 'weight'
      ? model.stepWeight(input.value, Number(step.dataset.step), input.placeholder)
      : model.stepReps(input.value, Number(step.dataset.step), input.placeholder);
    input.value = next;
    onSetEdit(input, next);
    return;
  }
  const action = event.target.closest('[data-action]');
  if (!action) return;
  const name = action.dataset.action;
  if (name === 'paste-program') {
    const field = document.getElementById('paste-json');
    await ingestProgramText(field ? field.value : state.draft, Boolean(state.program));
    return;
  }
  if (name === 'unit') {
    state.prefs.unit = action.dataset.unit === 'kg' ? 'kg' : 'lb';
    remember();
    render();
    return;
  }
  if (name === 'toggle-rpe') {
    state.prefs.rpe = !state.prefs.rpe;
    remember();
    render();
    return;
  }
    if (name === 'add-pause') {
    const entry = entryFrom(action);
    if (!entry) return;
    model.addPauseBox(state.logs, entry, action.dataset.name, Number(action.dataset.index));
    remember();
    maybeSyncCompletedEdit(entry);
    render();
    return;
  }
  if (name === 'add-set' || name === 'remove-set') {
    const entry = entryFrom(action);
    if (!entry) return;
    const prescribed = Number(action.dataset.prescribed);
    if (name === 'add-set') model.addEmptySet(state.logs, entry, action.dataset.name, prescribed);
    else model.removeLastExtraSet(state.logs, entry, action.dataset.name, prescribed);
    remember();
    maybeSyncCompletedEdit(entry);
    render();
    return;
  }
  if (name === 'toggle-set') {
    const entry = entryFrom(action);
    if (!entry) return;
    const exercise = exerciseByName(entry, action.dataset.name);
    if (!exercise) return;
    const index = Number(action.dataset.index);
    const record = loggedExercise(entry, exercise);
    const current = record?.sets?.[index];
    const done = !current?.done;
    if (done && !model.cleanText(current?.weight) && !model.cleanText(current?.reps)) {
      const previous = previousFor(entry, record?.name || exercise.name).previous;
      const prevSet = previous?.sets?.[index];
      if (prevSet) {
        if (model.cleanText(prevSet.weight)) {
          model.setLoggedSet(state.logs, entry, exercise.name, index, 'weight', model.convertWeight(prevSet.weight, prevSet.unit || 'lb', state.prefs.unit), Date.now(), state.prefs.unit);
        }
        if (model.cleanText(prevSet.reps)) model.setLoggedSet(state.logs, entry, exercise.name, index, 'reps', prevSet.reps);
      }
    }
    model.setSetDone(state.logs, entry, exercise.name, index, done);
    remember();
    maybeSyncCompletedEdit(entry);
    render();
    return;
  }
  if (name === 'same') {
    const entry = entryFrom(action);
    if (!entry) return;
    const previous = previousFor(entry, action.dataset.performed || action.dataset.name).previous;
    model.applySame(state.logs, entry, action.dataset.name, previous, state.prefs.unit);
    if (action.dataset.performed && model.normalizeName(action.dataset.performed) !== model.normalizeName(action.dataset.name)) {
      model.setPerformedName(state.logs, entry, action.dataset.name, action.dataset.performed);
    }
    remember();
    maybeSyncCompletedEdit(entry);
    render();
    return;
  }
  if (name === 'toggle-complete') {
    const entry = entryFrom(action);
    if (!entry) return;
    const session = state.logs.sessions[model.sessionId(entry)];
    const completing = !session?.completed;
    model.setCompleted(state.logs, entry, completing);
    remember();
    render();
    if (completing) runCloudSync({ entry, toast: true });
    else scheduleCloudSync(entry);
    return;
  }
  if (name === 'history') {
    const entry = findEntry(Number(currentRoute().week), Number(currentRoute().day));
    const exercise = entry ? exerciseByName(entry, action.dataset.name) : null;
    const info = exercise ? model.classifyExercise(exercise) : null;
    state.sheet = { kind: 'history', name: action.dataset.name, warmup: info?.warmup === true };
    render();
    return;
  }
  if (name === 'plates') {
    const entry = entryFrom(action);
    state.sheet = {
      kind: 'plates',
      weight: entry ? weightForPlates(entry, action.dataset.name, action.dataset.performed) : '',
    };
    render();
    return;
  }
  if (name === 'swap') {
    const entry = entryFrom(action);
    const exercise = exerciseByName(entry, action.dataset.name);
    const info = model.classifyExercise(exercise);
    state.sheet = {
      kind: 'swap',
      programmed: exercise?.name || action.dataset.name,
      performed: action.dataset.performed || action.dataset.name,
      options: info.substitutes,
    };
    render();
    return;
  }
  if (name === 'choose-swap') {
    const entry = entryFrom(action);
    if (entry) {
      model.setPerformedName(state.logs, entry, action.dataset.name, action.dataset.choice);
      remember();
      maybeSyncCompletedEdit(entry);
    }
    state.sheet = null;
    render();
    return;
  }
  if (name === 'close-sheet') {
    state.sheet = null;
    render();
    return;
  }
  if (name === 'copy-backup') {
    await copyBackup();
    return;
  }
  if (name === 'paste-backup') {
    await pasteBackup();
    return;
  }
  if (name === 'apply-transfer-text') {
    const field = document.getElementById('transfer-text');
    applyTransferText(field ? field.value : state.transferDraft);
    return;
  }
  if (name === 'dismiss-transfer') {
    try { localStorage.setItem(TRANSFER_DISMISS_KEY, '1'); } catch { /* still leave the screen */ }
    go(state.program ? '/' : '/settings');
    return;
  }
  if (name === 'export-csv') {
    download(`lift-log-${model.isoDate()}.csv`, model.buildCsv(entries(), state.logs), 'text/csv');
    return;
  }
  if (name === 'share-csv') {
    shareCsv();
    return;
  }
  if (name === 'export-json') {
    download(`lift-log-backup-${model.isoDate()}.json`, JSON.stringify(exportPayload(), null, 2), 'application/json');
    return;
  }
  if (name === 'backup-now') {
    await runCloudSync({ toast: true, manual: true });
    return;
  }
  if (name === 'restore-cloud') {
    const result = await restoreFromCloud();
    if (result.restored) {
      state.syncNotice = state.restoreNotice;
      const next = model.nextUp(entries(), state.logs);
      if (state.program && next) go(`/day/${next.week}/${next.day}`);
      else render();
    } else if (result.merged) {
      state.syncNotice = 'Merged newer sessions from cloud backup';
      render();
    } else {
      state.syncNotice = cloudConfigured() ? 'No cloud sessions to restore' : 'Cloud backup is not configured';
      render();
    }
  }
});

window.addEventListener('hashchange', () => {
  if (state.ready) render();
});

function showUpdateBanner() {
  const banner = document.getElementById('update-banner');
  if (!banner) return;
  banner.hidden = false;
}

function watchUpdates() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data?.type === 'update-ready' && Date.now() - bootedAt > 1500) showUpdateBanner();
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (Date.now() - bootedAt > 1500) showUpdateBanner();
  });
  navigator.serviceWorker.getRegistration?.().then((reg) => {
    if (reg?.waiting && navigator.serviceWorker.controller) showUpdateBanner();
  }).catch(() => {});
}

function applyImportedBackup(parsed) {
  let hadSessions = false;
  try {
    snapshotBeforeImport();
    hadSessions = model.sessionCount(state.logs) > 0;
  } catch {
    state.error = 'Could not save a safety copy, so nothing was imported.';
    render();
    return;
  }
  const merged = model.mergeLogs(state.logs, parsed.logs);
  state.logs = merged.logs;
  if (!state.program && parsed.program) state.program = parsed.program;
  if (!hadSessions && parsed.prefs && typeof parsed.prefs === 'object') {
    if (parsed.prefs.unit === 'lb' || parsed.prefs.unit === 'kg') state.prefs.unit = parsed.prefs.unit;
    if (typeof parsed.prefs.rpe === 'boolean') state.prefs.rpe = parsed.prefs.rpe;
  }
  state.transferSummary = model.mergeSummary(merged);
  state.error = '';
  state.unlockError = '';
  try { persist(); }
  catch {
    state.error = 'Could not save on this phone (storage is blocked or full).';
    render();
    return;
  }
  if (currentRoute().name === 'transfer') render();
  else go(state.program ? '/transfer' : '/transfer');
}

function applyTransferText(text) {
  let data;
  try { data = JSON.parse(String(text || '').trim()); }
  catch {
    state.error = 'That backup is not valid JSON.';
    state.showTransferBox = true;
    render();
    return;
  }
  let parsed;
  try { parsed = model.parseBackup(data); }
  catch (error) {
    state.error = error.message || 'That backup could not be read.';
    state.showTransferBox = true;
    render();
    return;
  }
  state.transferDraft = String(text || '');
  applyImportedBackup(parsed);
}

async function copyBackup() {
  const text = JSON.stringify(exportPayload());
  state.transferDraft = text;
  try {
    if (!navigator.clipboard?.writeText) throw new Error('no clipboard');
    await navigator.clipboard.writeText(text);
    state.transferNote = 'Copied. Open Lift Log from the home screen, then tap Paste backup.';
    state.showTransferBox = false;
    state.error = '';
  } catch {
    state.showTransferBox = true;
    state.transferNote = 'Copy was blocked. Select the backup text below and copy it.';
  }
  render();
}

async function pasteBackup() {
  try {
    if (!navigator.clipboard?.readText) throw new Error('no clipboard read');
    const text = await navigator.clipboard.readText();
    if (!text) throw new Error('empty');
    applyTransferText(text);
    return;
  } catch {
    state.showTransferBox = true;
    state.transferNote = 'Clipboard read was blocked. Long-press the box, choose Paste, then tap Restore pasted backup.';
    render();
  }
}

async function boot() {
  bootedAt = Date.now();
  try { navigator.storage?.persist?.(); } catch { /* best-effort on iOS */ }
  loadStored();
  watchUpdates();
  const parsed = model.parseHash(location.hash);
  if (parsed.key) state.key = parsed.key;
  if (state.key && state.key.length === 43) {
    const install = await prepareInstall(state.key);
    if (install === 'reloading') return;
  } else if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  if (parsed.key) await unlock(parsed.key);
  await loadSyncConfig();
  if (cloudConfigured() && navigator.onLine) {
    const localEmpty = model.sessionCount(state.logs) === 0;
    await restoreFromCloud({ silent: !localEmpty });
    if (localEmpty && restoredFromCloud && state.restoreNotice) showToast(state.restoreNotice);
  }
  retryPendingSync();
  state.ready = true;
  document.documentElement.dataset.standalone = isStandalone() ? 'true' : 'false';
  const route = model.parseHash(location.hash);
  if (state.key && !route.key && route.route !== '/') {
    if (replaceHash(route.route)) return;
  }
  let dismissed = false;
  try { dismissed = localStorage.getItem(TRANSFER_DISMISS_KEY) === '1'; } catch { dismissed = true; }
  const offerTransfer = isStandalone()
    && model.sessionCount(state.logs) === 0
    && !dismissed
    && !restoredFromCloud;
  if (offerTransfer && (route.route === '/' || route.route.startsWith('/day/'))) {
    if (replaceHash('/transfer')) return;
  }
  if (route.route === '/' && state.program && !offerTransfer) {
    const next = model.nextUp(entries(), state.logs);
    if (next && replaceHash(`/day/${next.week}/${next.day}`)) return;
    if (replaceHash('/program')) return;
  }
  render();
  if (state.restoreNotice) showToast(state.restoreNotice);
}

window.addEventListener('online', () => {
  retryPendingSync();
  if (state.ready && currentRoute().name === 'transfer') render();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') retryPendingSync();
});

boot();
