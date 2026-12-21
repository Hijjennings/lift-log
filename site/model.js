/** Pure program/log helpers. No DOM, no network. */

export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function displayName(name) {
  return String(name ?? '').trim().replace(/\s+/g, ' ');
}

/** Case- and whitespace-insensitive exercise identity. */
export function normalizeName(name) {
  return displayName(name).toLowerCase();
}

export function emptyLogs() {
  return { sessions: {} };
}

export function sessionId(entry) {
  return `${entry.week}-${entry.day}`;
}

function finiteNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
}

export function cleanText(value) {
  if (value == null) return '';
  return String(value).trim();
}

export function validateProgram(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Program must be a JSON object.');
  }
  if (!Array.isArray(data.days)) {
    throw new Error('Program is missing a days array.');
  }
  if (data.days.length === 0 && !(Array.isArray(data.schedule) && data.schedule.length > 0)) {
    throw new Error('Program has no days.');
  }
  data.days.forEach((day, index) => {
    if (!day || typeof day !== 'object' || Array.isArray(day)) {
      throw new Error(`Day ${index + 1} is not an object.`);
    }
    const week = finiteNumber(day.week);
    const dayNum = finiteNumber(day.day);
    if (week == null || dayNum == null) {
      throw new Error(`Day ${index + 1} needs a numeric week and day.`);
    }
    if (!Array.isArray(day.exercises)) {
      throw new Error(`Week ${week} Day ${dayNum} is missing an exercises array.`);
    }
    day.exercises.forEach((exercise, exerciseIndex) => {
      if (!exercise || typeof exercise !== 'object') {
        throw new Error(`Week ${week} Day ${dayNum} exercise ${exerciseIndex + 1} is not an object.`);
      }
      if (!displayName(exercise.name)) {
        throw new Error(`Week ${week} Day ${dayNum} exercise ${exerciseIndex + 1} needs a name.`);
      }
      if (finiteNumber(exercise.sets) == null || finiteNumber(exercise.sets) < 0) {
        throw new Error(`Week ${week} Day ${dayNum} exercise ${exerciseIndex + 1} needs a numeric sets count.`);
      }
      const reps = exercise.reps;
      const repsOk = typeof reps === 'string'
        || (Array.isArray(reps) && reps.every((item) => typeof item === 'string'));
      if (!repsOk) {
        throw new Error(`Week ${week} Day ${dayNum} exercise ${exerciseIndex + 1} reps must be a string or an array of strings.`);
      }
    });
    if (day.restText != null && !Array.isArray(day.restText)) {
      throw new Error(`Week ${week} Day ${dayNum} restText must be an array.`);
    }
  });
  return data;
}

function weekdayNumber(name) {
  if (name == null) return null;
  const found = WEEKDAYS.findIndex((day) => day.toLowerCase() === String(name).trim().toLowerCase());
  return found === -1 ? null : found + 1;
}

export function buildEntries(program) {
  const entries = [];
  const seen = new Set();
  for (const day of program?.days || []) {
    const week = finiteNumber(day?.week);
    const dayNum = finiteNumber(day?.day);
    if (week == null || dayNum == null) continue;
    const id = `${week}-${dayNum}`;
    seen.add(id);
    entries.push({
      week,
      day: dayNum,
      dayOfWeek: day.dayOfWeek || WEEKDAYS[dayNum - 1] || '',
      source: 'day',
      record: day,
    });
  }
  for (const row of program?.schedule || []) {
    const week = finiteNumber(row?.week);
    const dayNum = weekdayNumber(row?.dayOfWeek);
    if (week == null || dayNum == null) continue;
    const id = `${week}-${dayNum}`;
    if (seen.has(id)) continue;
    seen.add(id);
    entries.push({
      week,
      day: dayNum,
      dayOfWeek: WEEKDAYS[dayNum - 1],
      source: 'schedule',
      schedule: row,
    });
  }
  entries.sort((a, b) => a.week - b.week || a.day - b.day);
  return entries;
}

export function isRestEntry(entry) {
  return entry?.source === 'day' && entry.record?.isRest === true;
}

export function isScheduleOnly(entry) {
  return entry?.source === 'schedule';
}

export function entryWorkout(entry) {
  if (!entry) return '';
  if (entry.source === 'schedule') return cleanText(entry.schedule?.workout);
  return cleanText(entry.record?.workout) || cleanText(entry.record?.scheduleWorkout);
}

export function entryTitle(entry) {
  if (entry?.source === 'day' && cleanText(entry.record?.titlePrinted)) {
    return cleanText(entry.record.titlePrinted);
  }
  const workout = entryWorkout(entry);
  const base = `Week ${entry.week} Day ${entry.day}`;
  return workout ? `${base}: ${workout}` : base;
}

export function entryFocus(entry) {
  if (entry?.source !== 'day') return '';
  return cleanText(entry.record?.focus);
}

/** Optional warning string on a day. Missing, blank, and non-strings are ignored. */
export function entryFlag(entry) {
  const raw = entry?.source === 'schedule' ? entry.schedule?.flag : entry?.record?.flag;
  return typeof raw === 'string' ? cleanText(raw) : '';
}

export function entryPage(entry) {
  if (entry?.source !== 'day') return null;
  return entry.record?.page ?? null;
}

export function isComplete(logs, entry) {
  return logs?.sessions?.[sessionId(entry)]?.completed === true;
}

/** Next workout skips rest days. Schedule-only days (deload) remain eligible. */
export function nextUp(entries, logs) {
  return entries.find((entry) => !isRestEntry(entry) && !isComplete(logs, entry)) || null;
}

export function repsArray(exercise) {
  const reps = exercise?.reps;
  if (Array.isArray(reps)) return reps.filter((item) => typeof item === 'string');
  if (typeof reps === 'string' && reps.trim()) return [reps];
  return [];
}

export function prescribedSets(exercise) {
  const count = finiteNumber(exercise?.sets);
  if (count == null || count < 0) return 0;
  return Math.floor(count);
}

/**
 * One label per set row. A per-set string wins. A one-element array is the
 * range for every set, including when sets exceed reps.length.
 */
export function repForSet(exercise, index) {
  const reps = repsArray(exercise);
  if (reps.length === 0) return '';
  if (index < reps.length) return reps[index];
  if (reps.length === 1) return reps[0];
  return '';
}

/** The reps entry for this set index. A repeated single range is not a new line. */
export function setLine(exercise, index) {
  const reps = repsArray(exercise);
  if (index < 0 || index >= reps.length) return '';
  return reps[index];
}

export function clusterSplit(line) {
  const text = cleanText(line);
  if (!text) return null;
  const match = text.match(/(\d+)\s*[xX×]\s*(\d+)/);
  if (!match) return null;
  const count = Number(match[1]);
  const each = Number(match[2]);
  if (!Number.isInteger(count) || count < 1 || count > 20 || !Number.isInteger(each) || each < 1) return null;
  return { count, reps: String(each) };
}

export function dropExtraCount(line) {
  const text = cleanText(line);
  if (!text) return 0;
  if (/triple\s+drop\s+set/i.test(text)) return 3;
  if (/double\s+drop\s+set/i.test(text) || /\bdbl\s+drop\s+set/i.test(text)) return 2;
  return 0;
}

export function isRestPauseLine(line) {
  const text = cleanText(line);
  if (!text || /do\s+not\s+rest[\s-]*pause/i.test(text)) return false;
  if (/rest[\s-]*pause/i.test(text)) return true;
  return /\bRP$/i.test(text);
}

export function visibleSetCount(exercise, loggedLength) {
  return Math.max(prescribedSets(exercise), loggedLength || 0);
}

function childFilled(row) {
  return cleanText(row?.weight) !== '' || cleanText(row?.reps) !== '';
}

function filledSet(set) {
  if (cleanText(set?.weight) !== '' || cleanText(set?.reps) !== '') return true;
  if ((set?.pauses || []).some((item) => cleanText(item) !== '')) return true;
  if ((set?.drops || []).some(childFilled)) return true;
  if ((set?.cluster || []).some(childFilled)) return true;
  return false;
}

export function ensureSession(logs, entry) {
  if (!logs.sessions) logs.sessions = {};
  const id = sessionId(entry);
  if (!logs.sessions[id]) {
    logs.sessions[id] = {
      week: entry.week,
      day: entry.day,
      date: null,
      startedAt: null,
      completed: false,
      exercises: {},
    };
  }
  return logs.sessions[id];
}

/** Extra field used by cloud merge. Older sessions without it still load. */
export function stampSession(session, now = Date.now()) {
  if (session && typeof session === 'object') session.updatedAt = now;
  return session;
}

export function isoDate(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function formatDisplayDate(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!match) return '';
  const month = MONTHS[Number(match[2]) - 1];
  if (!month) return '';
  return `${month} ${Number(match[3])}, ${match[1]}`;
}

/** Keep free text such as BW, 25s, 8-10, 135+chains. Cap only for storage size. */
export function storeText(raw) {
  return String(raw ?? '').slice(0, 120);
}

export function sanitizeWeight(raw) {
  return storeText(raw);
}

export function sanitizeReps(raw) {
  return storeText(raw);
}

/** Leading number, if the text starts with one. BW+25 and chains have none. */
export function leadingNumber(raw) {
  const text = String(raw ?? '');
  const match = /^\s*(\d+(?:\.\d+)?)/.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  const end = match.index + match[0].length;
  return { value, start: end - match[1].length, end, raw: match[1] };
}

export function formatNumber(value) {
  const rounded = Math.round(value * 10) / 10;
  if (!Number.isFinite(rounded)) return '';
  if (Object.is(rounded, -0)) return '0';
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function stepField(current, delta, placeholder, reps) {
  const typed = String(current ?? '');
  const blank = cleanText(typed) === '';
  const source = blank ? String(placeholder ?? '') : typed;
  const lead = leadingNumber(source);
  if (!lead) {
    if (cleanText(source) !== '') return typed;
    const next = Math.max(0, delta);
    return reps ? String(Math.round(next)) : formatNumber(next);
  }
  const next = Math.max(0, lead.value + delta);
  const formatted = reps ? String(Math.round(next)) : formatNumber(next);
  return `${source.slice(0, lead.start)}${formatted}${source.slice(lead.end)}`;
}

export function stepWeight(current, delta, placeholder) {
  return stepField(current, delta, placeholder, false);
}

export function stepReps(current, delta, placeholder) {
  return stepField(current, delta, placeholder, true);
}

function touchLogged(session, now) {
  const any = Object.values(session.exercises).some((exercise) => exercise.sets.some(filledSet));
  if (!any) return;
  if (!session.startedAt) session.startedAt = now;
  if (!session.date) session.date = isoDate(new Date(now));
}

export function setLoggedSet(logs, entry, exerciseName, setIndex, field, value, now = Date.now(), unit = 'lb') {
  const session = ensureSession(logs, entry);
  const key = normalizeName(exerciseName);
  if (!key) return session;
  if (!session.exercises[key]) {
    session.exercises[key] = { name: displayName(exerciseName), sets: [] };
  }
  const exercise = session.exercises[key];
  while (exercise.sets.length <= setIndex) exercise.sets.push({ weight: '', reps: '' });
  const raw = String(value ?? '');
  if (field === 'weight') {
    exercise.sets[setIndex].weight = raw;
    exercise.sets[setIndex].unit = unit === 'kg' ? 'kg' : 'lb';
  }
  if (field === 'reps') exercise.sets[setIndex].reps = raw;
  if (field === 'rpe') exercise.sets[setIndex].rpe = raw;
  touchLogged(session, now);
  stampSession(session, now);
  return session;
}

function ensureLoggedSet(logs, entry, exerciseName, setIndex) {
  const session = ensureSession(logs, entry);
  const key = normalizeName(exerciseName);
  if (!session.exercises[key]) session.exercises[key] = { name: displayName(exerciseName), sets: [] };
  const exercise = session.exercises[key];
  while (exercise.sets.length <= setIndex) exercise.sets.push({ weight: '', reps: '' });
  return { session, set: exercise.sets[setIndex] };
}

/** Additive child rows. Missing arrays on old sets stay missing until a value is written. */
export function setLoggedPart(logs, entry, exerciseName, setIndex, part, partIndex, field, value, now = Date.now(), unit = 'lb') {
  const { session, set } = ensureLoggedSet(logs, entry, exerciseName, setIndex);
  const raw = String(value ?? '');
  const index = Number(partIndex);
  if (part === 'pause') {
    if (!Array.isArray(set.pauses)) set.pauses = [];
    while (set.pauses.length <= index) set.pauses.push('');
    set.pauses[index] = raw;
  } else if (part === 'drop' || part === 'cluster') {
    const key = part === 'drop' ? 'drops' : 'cluster';
    if (!Array.isArray(set[key])) set[key] = [];
    while (set[key].length <= index) set[key].push({ weight: '', reps: '' });
    if (field === 'weight') {
      set[key][index].weight = raw;
      set[key][index].unit = unit === 'kg' ? 'kg' : 'lb';
    } else if (field === 'reps') set[key][index].reps = raw;
  }
  touchLogged(session, now);
  stampSession(session, now);
  return session;
}

export function addPauseBox(logs, entry, exerciseName, setIndex) {
  const { session, set } = ensureLoggedSet(logs, entry, exerciseName, setIndex);
  const current = Array.isArray(set.pauses) ? set.pauses.length : 0;
  const next = Math.max(current, 1) + 1;
  if (!Array.isArray(set.pauses)) set.pauses = [];
  while (set.pauses.length < next) set.pauses.push('');
  touchLogged(session, Date.now());
  stampSession(session);
  return set.pauses.length;
}

export function sanitizeRpe(raw) {
  let value = String(raw ?? '').replace(/[^\d.]/g, '');
  const dot = value.indexOf('.');
  if (dot !== -1) {
    value = `${value.slice(0, dot + 1)}${value.slice(dot + 1).replace(/\./g, '').slice(0, 1)}`;
  }
  value = value.slice(0, 4);
  if (value === '' || value === '.') return '';
  const number = Number(value);
  if (Number.isFinite(number) && number > 10) return '10';
  return value;
}

export function addEmptySet(logs, entry, exerciseName, prescribed) {
  const session = ensureSession(logs, entry);
  const key = normalizeName(exerciseName);
  if (!session.exercises[key]) {
    session.exercises[key] = { name: displayName(exerciseName), sets: [] };
  }
  const exercise = session.exercises[key];
  const visible = Math.max(prescribed, exercise.sets.length);
  while (exercise.sets.length < visible + 1) exercise.sets.push({ weight: '', reps: '' });
  stampSession(session);
  return exercise.sets.length;
}

export function removeLastExtraSet(logs, entry, exerciseName, prescribed) {
  const exercise = logs.sessions?.[sessionId(entry)]?.exercises?.[normalizeName(exerciseName)];
  if (!exercise) return;
  if (exercise.sets.length > prescribed) {
    exercise.sets.pop();
    stampSession(logs.sessions[sessionId(entry)]);
  }
}

export function setSessionDate(logs, entry, iso) {
  const session = ensureSession(logs, entry);
  session.date = iso || null;
  stampSession(session);
  return session;
}

export function setCompleted(logs, entry, completed, now = Date.now()) {
  const session = ensureSession(logs, entry);
  session.completed = Boolean(completed);
  if (session.completed && !session.date) session.date = isoDate(new Date(now));
  stampSession(session, now);
  return session;
}

/** Calendar day the sets were actually performed. An edited date wins over the log timestamp. */
export function performedDate(session) {
  if (session?.date && /^\d{4}-\d{2}-\d{2}$/.test(session.date)) return session.date;
  if (session?.startedAt) return isoDate(new Date(session.startedAt));
  return '';
}

export function normalizeWorkout(value) {
  return cleanText(value).toLowerCase().replace(/\s+/g, ' ');
}

function workoutOfSession(session, entries) {
  if (typeof session?.workout === 'string' && cleanText(session.workout)) return cleanText(session.workout);
  const match = (entries || []).find((item) => item.week === session.week && item.day === session.day);
  return match ? entryWorkout(match) : '';
}

/**
 * Most recent other session of this exercise by the date it was performed.
 * Pass options.workout (Push 1, Push 2, …) to stay on that program workout.
 * A back-dated session counts. A session dated after the one on screen does not.
 * Same-day ties break on startedAt, then program position.
 */
export function findPrevious(logs, entry, exerciseName, options = {}) {
  const target = normalizeName(exerciseName);
  if (!target || !entry) return null;
  const wanted = options.workout ? normalizeWorkout(options.workout) : '';
  const list = options.entries || [];
  const current = logs?.sessions?.[sessionId(entry)];
  const currentDate = current ? performedDate(current) : '';
  const currentStarted = current?.startedAt ?? null;
  let best = null;
  for (const session of Object.values(logs?.sessions || {})) {
    if (session.week === entry.week && session.day === entry.day) continue;
    const sessionWorkout = workoutOfSession(session, list);
    if (wanted && normalizeWorkout(sessionWorkout) !== wanted) continue;
    let exercise = null;
    for (const [key, item] of Object.entries(session.exercises || {})) {
      const name = normalizeName(item?.name) || key;
      if (name === target) {
        exercise = item;
        break;
      }
    }
    if (!exercise?.sets?.some(filledSet)) continue;
    const date = performedDate(session);
    if (!date) continue;
    if (currentDate) {
      if (date > currentDate) continue;
      if (date === currentDate) {
        const otherStarted = session.startedAt ?? 0;
        const mine = currentStarted ?? Number.POSITIVE_INFINITY;
        if (otherStarted >= mine) continue;
      }
    }
    const candidate = {
      startedAt: session.startedAt || 0,
      date,
      week: session.week,
      day: session.day,
      workout: sessionWorkout,
      name: exercise.name,
      sets: exercise.sets.map((set) => ({
        weight: String(set?.weight ?? ''),
        reps: String(set?.reps ?? ''),
        unit: set?.unit === 'kg' ? 'kg' : 'lb',
        rpe: String(set?.rpe ?? ''),
        drop: set?.drop === true,
        pauses: Array.isArray(set?.pauses) ? set.pauses.map((item) => String(item ?? '')) : [],
        drops: Array.isArray(set?.drops) ? set.drops.map((row) => ({
          weight: String(row?.weight ?? ''),
          reps: String(row?.reps ?? ''),
          unit: row?.unit === 'kg' ? 'kg' : 'lb',
        })) : [],
        cluster: Array.isArray(set?.cluster) ? set.cluster.map((row) => ({
          weight: String(row?.weight ?? ''),
          reps: String(row?.reps ?? ''),
          unit: row?.unit === 'kg' ? 'kg' : 'lb',
        })) : [],
      })),
    };
    const better = !best
      || candidate.date > best.date
      || (candidate.date === best.date && candidate.startedAt > best.startedAt)
      || (candidate.date === best.date && candidate.startedAt === best.startedAt
        && (candidate.week > best.week || (candidate.week === best.week && candidate.day > best.day)));
    if (better) best = candidate;
  }
  return best;
}

export function formatPerformed(set, displayUnit) {
  const from = set?.unit === 'kg' ? 'kg' : 'lb';
  const unit = displayUnit === 'kg' || (!displayUnit && from === 'kg') ? 'kg' : 'lb';
  const weight = cleanText(set?.weight);
  const reps = cleanText(set?.reps);
  const shown = weight
    ? (displayUnit && displayUnit !== from ? convertWeight(weight, from, displayUnit) : weight)
    : '';
  const label = unit === 'kg' ? 'kg' : 'lb';
  const numeric = shown && leadingNumber(shown) && leadingNumber(shown).end === shown.length;
  const pauses = (Array.isArray(set?.pauses) ? set.pauses : []).map((item) => cleanText(item)).filter(Boolean);
  let core = '';
  if (shown && reps) core = numeric ? `${shown} ${label} × ${reps}` : `${shown} × ${reps}`;
  else if (shown) core = numeric ? `${shown} ${label}` : shown;
  else if (reps) core = `${reps} reps`;
  if (core && pauses.length) return `${core} + ${pauses.join(' + ')}`;
  if (pauses.length) return pauses.join(' + ');
  return core;
}

function csvCell(value) {
  const text = value == null ? '' : String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function pushLoggedRows(lines, session, workout, orderedNames) {
  if (!session) return false;
  const completed = session.completed ? 'true' : 'false';
  const date = session.date || '';
  let any = false;
  const seen = new Set();
  const emit = (name, sets) => {
    sets.forEach((set, index) => {
      if (!filledSet(set)) return;
      any = true;
      const push = (setLabel, weight, reps) => {
        lines.push([
          date,
          session.week,
          session.day,
          workout,
          name,
          setLabel,
          weight ?? '',
          reps ?? '',
          completed,
        ].map(csvCell).join(','));
      };
      if (cleanText(set.weight) || cleanText(set.reps)) push(index + 1, set.weight, set.reps);
      (set.pauses || []).forEach((pause, pauseIndex) => {
        if (cleanText(pause)) push(`${index + 1} pause ${pauseIndex + 1}`, set.weight ?? '', pause);
      });
      (set.drops || []).forEach((row, dropIndex) => {
        if (childFilled(row)) push(`${index + 1} drop ${dropIndex + 1}`, row.weight, row.reps);
      });
      (set.cluster || []).forEach((row, clusterIndex) => {
        if (childFilled(row)) push(`${index + 1} cluster ${clusterIndex + 1}`, row.weight, row.reps);
      });
    });
  };
  for (const name of orderedNames) {
    const key = normalizeName(name);
    seen.add(key);
    emit(displayName(name), session.exercises?.[key]?.sets || []);
  }
  for (const exercise of Object.values(session.exercises || {})) {
    const key = normalizeName(exercise.name);
    if (seen.has(key)) continue;
    emit(exercise.name, exercise.sets || []);
  }
  if (!any && session.completed) {
    lines.push([date, session.week, session.day, workout, '', '', '', '', 'true'].map(csvCell).join(','));
    return true;
  }
  return any;
}

export function buildCsv(entries, logs) {
  const header = ['date', 'week', 'day', 'workout', 'exercise', 'set', 'weight', 'reps', 'completed_day'];
  const lines = [header.join(',')];
  const seen = new Set();
  for (const entry of entries) {
    const id = sessionId(entry);
    seen.add(id);
    const names = entry.source === 'day' ? (entry.record.exercises || []).map((exercise) => exercise.name) : [];
    pushLoggedRows(lines, logs?.sessions?.[id], entryWorkout(entry), names);
  }
  for (const [id, session] of Object.entries(logs?.sessions || {})) {
    if (seen.has(id)) continue;
    pushLoggedRows(lines, session, '', Object.values(session.exercises || {}).map((exercise) => exercise.name));
  }
  return `${lines.join('\n')}\n`;
}

export function glossaryEntries(program) {
  if (!Array.isArray(program?.glossary)) return [];
  return program.glossary
    .filter((item) => item && typeof item.term === 'string' && item.term.trim())
    .map((item) => ({ term: item.term.trim(), text: item.text == null ? '' : String(item.text) }));
}

export function deloadView(program) {
  const deload = program?.deload;
  if (!deload || typeof deload !== 'object') return { title: '', page: null, blocks: [] };
  let blocks = [];
  if (Array.isArray(deload.paragraphs) && deload.paragraphs.some((item) => cleanText(item))) {
    blocks = deload.paragraphs.map((item) => String(item)).filter((item) => item.trim());
  } else if (cleanText(deload.text)) {
    blocks = String(deload.text).split(/\n/).map((item) => item.trim()).filter(Boolean);
  }
  return {
    title: cleanText(deload.title) || 'Deload',
    page: deload.page ?? null,
    blocks,
  };
}

export function restLines(entry) {
  if (entry?.source !== 'day' || !Array.isArray(entry.record?.restText)) return [];
  return entry.record.restText.map((line) => String(line)).filter((line) => line.trim());
}

export function programLabel(program) {
  const source = program?.source;
  if (typeof source === 'string' && source.trim()) return source.trim();
  if (source && typeof source === 'object') {
    return cleanText(source.title) || cleanText(source.file) || 'Loaded program';
  }
  return 'Loaded program';
}

export function parseBackup(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Backup must be a JSON object.');
  }
  if (!data.program) throw new Error('Backup is missing the program.');
  validateProgram(data.program);
  const logs = data.logs && typeof data.logs === 'object' && data.logs.sessions && typeof data.logs.sessions === 'object'
    ? data.logs
    : emptyLogs();
  const prefs = data.prefs && typeof data.prefs === 'object' && !Array.isArray(data.prefs) ? data.prefs : null;
  return { program: data.program, logs: { sessions: logs.sessions }, prefs };
}

export function workoutProgress(entries, logs) {
  const workouts = entries.filter((entry) => !isRestEntry(entry));
  const done = workouts.filter((entry) => isComplete(logs, entry)).length;
  return { done, total: workouts.length };
}

const LB_PER_KG = 2.2046226218;
const PLATES = {
  lb: [45, 25, 10, 5, 2.5],
  kg: [25, 20, 15, 10, 5, 2.5, 1.25],
};
const BAR = { lb: 45, kg: 20 };

export function weightStep(unit) {
  return unit === 'kg' ? 1.25 : 2.5;
}

export function convertWeight(value, fromUnit, toUnit) {
  const from = fromUnit === 'kg' ? 'kg' : 'lb';
  const to = toUnit === 'kg' ? 'kg' : 'lb';
  const text = String(value ?? '');
  const lead = leadingNumber(text);
  if (!lead) return cleanText(text) ? text : '';
  if (from === to) return text;
  const pounds = from === 'kg' ? lead.value * LB_PER_KG : lead.value;
  const out = to === 'kg' ? pounds / LB_PER_KG : pounds;
  return `${text.slice(0, lead.start)}${formatNumber(out)}${text.slice(lead.end)}`;
}

export function displayWeight(set, unit) {
  const stored = cleanText(set?.weight);
  if (!stored) return '';
  const from = set?.unit === 'kg' ? 'kg' : 'lb';
  const to = unit === 'kg' ? 'kg' : 'lb';
  if (from === to) return stored;
  return convertWeight(stored, from, to);
}

/** v1 logs are already { sessions }. Extra fields are kept. Missing units mean pounds. */
export function migrateLogs(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyLogs();
  const sessions = raw.sessions && typeof raw.sessions === 'object' && !Array.isArray(raw.sessions)
    ? raw.sessions
    : {};
  return { sessions };
}

export function isInProgress(logs, entry) {
  const session = logs?.sessions?.[sessionId(entry)];
  if (!session || session.completed) return false;
  return Object.values(session.exercises || {}).some((exercise) => (exercise.sets || []).some(filledSet));
}

export function parseNotes(notes) {
  const text = cleanText(notes);
  const substitutes = [];
  const pattern = /can substitute w\/\s*([^.;\n]+)/gi;
  let match = pattern.exec(text);
  while (match) {
    for (const part of match[1].split(/\s*,\s*|\s+or\s+/i)) {
      const name = cleanText(part);
      if (name) substitutes.push(name);
    }
    match = pattern.exec(text);
  }
  return {
    text,
    warmup: /warm[\s-]*up/i.test(text),
    drop: /drop\s*set/i.test(text),
    noRest: /no\s*rest/i.test(text),
    superset: /super\s*set/i.test(text),
    substitutes,
  };
}

export function classifyExercise(exercise) {
  const notes = parseNotes(exercise?.notes);
  const count = prescribedSets(exercise);
  return {
    ...notes,
    dropSetIndex: notes.drop && count > 0 ? count - 1 : -1,
  };
}

export function parseRest(rest) {
  const text = cleanText(rest);
  if (!text) return { seconds: null, label: '' };
  const toSeconds = (amount, unitToken) => {
    const unit = unitToken && /^s(ec(ond)?s?)?$/i.test(unitToken) ? 'sec' : 'min';
    const value = Number(amount);
    if (!Number.isFinite(value)) return null;
    return Math.round(unit === 'sec' ? value : value * 60);
  };
  const range = text.match(/(\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(\d+(?:\.\d+)?)\s*(min(?:ute)?s?|sec(?:ond)?s?|m|s)?/i);
  if (range) {
    const low = toSeconds(range[1], range[3]);
    const high = toSeconds(range[2], range[3]);
    if (low == null || high == null) return { seconds: null, label: text };
    return { seconds: Math.min(low, high), label: text, low: Math.min(low, high), high: Math.max(low, high) };
  }
  const single = text.match(/(\d+(?:\.\d+)?)\s*(min(?:ute)?s?|sec(?:ond)?s?|m|s)/i);
  if (single) {
    return { seconds: toSeconds(single[1], single[2]), label: text };
  }
  return { seconds: null, label: text };
}

/** No timer on the set that drops straight into the next one. */
export function restAfterSet(exercise, setIndex) {
  const info = classifyExercise(exercise);
  const count = prescribedSets(exercise);
  if (info.drop && info.noRest && setIndex === count - 2) return null;
  const timing = parseRest(exercise?.rest);
  if (!timing.seconds) return null;
  return timing;
}

export function formatClock(seconds) {
  const total = Math.max(0, Math.ceil(Number(seconds) || 0));
  const minutes = Math.floor(total / 60);
  const remain = total % 60;
  return `${minutes}:${String(remain).padStart(2, '0')}`;
}

export function platePlan(weight, unit = 'lb') {
  const chosen = unit === 'kg' ? 'kg' : 'lb';
  const target = Number(weight);
  const bar = BAR[chosen];
  if (!Number.isFinite(target)) {
    return { unit: chosen, bar, perSide: [], remainder: 0, underBar: false, empty: true };
  }
  if (target < bar) {
    return { unit: chosen, bar, perSide: [], remainder: 0, underBar: true, empty: false };
  }
  let remaining = (target - bar) / 2;
  const perSide = [];
  for (const plate of PLATES[chosen]) {
    while (remaining + 1e-6 >= plate) {
      perSide.push(plate);
      remaining -= plate;
    }
  }
  return {
    unit: chosen,
    bar,
    perSide,
    remainder: Math.round(remaining * 100) / 100,
    underBar: false,
    empty: false,
  };
}

export function estimated1RM(weight, reps) {
  const pounds = leadingNumber(weight)?.value;
  const count = leadingNumber(reps)?.value;
  if (pounds == null || pounds <= 0) return null;
  if (count == null || count < 1 || count > 12) return null;
  if (count === 1) return pounds;
  return pounds * (1 + count / 30);
}

export function setPerformedName(logs, entry, programmedName, performedName) {
  const session = ensureSession(logs, entry);
  const key = normalizeName(programmedName);
  if (!key) return session;
  if (!session.exercises[key]) {
    session.exercises[key] = { name: displayName(performedName), sets: [] };
  }
  session.exercises[key].programmed = displayName(programmedName);
  session.exercises[key].name = displayName(performedName || programmedName);
  stampSession(session);
  return session;
}

export function setDayNote(logs, entry, note) {
  const session = ensureSession(logs, entry);
  session.note = String(note ?? '').slice(0, 2000);
  stampSession(session);
  return session;
}

export function setExerciseNote(logs, entry, exerciseName, note) {
  const session = ensureSession(logs, entry);
  const key = normalizeName(exerciseName);
  if (!key) return session;
  if (!session.exercises[key]) session.exercises[key] = { name: displayName(exerciseName), sets: [] };
  session.exercises[key].note = String(note ?? '').slice(0, 2000);
  stampSession(session);
  return session;
}

export function setSetDone(logs, entry, exerciseName, setIndex, done, now = Date.now()) {
  const session = ensureSession(logs, entry);
  const key = normalizeName(exerciseName);
  if (!key) return session;
  if (!session.exercises[key]) session.exercises[key] = { name: displayName(exerciseName), sets: [] };
  const exercise = session.exercises[key];
  while (exercise.sets.length <= setIndex) exercise.sets.push({ weight: '', reps: '' });
  exercise.sets[setIndex].done = Boolean(done);
  if (done) touchLogged(session, now);
  stampSession(session, now);
  return session;
}

export function annotateLoggedExercise(logs, entry, programmedName, info) {
  const exercise = logs?.sessions?.[sessionId(entry)]?.exercises?.[normalizeName(programmedName)];
  if (!exercise || !info) return false;
  let changed = false;
  if (info.warmup && exercise.warmup !== true) {
    exercise.warmup = true;
    changed = true;
  }
  if (info.dropSetIndex >= 0) {
    const set = exercise.sets?.[info.dropSetIndex];
    if (set && set.drop !== true) {
      set.drop = true;
      changed = true;
    }
  }
  return changed;
}

export function applySame(logs, entry, exerciseName, previous, unit = 'lb', now = Date.now()) {
  if (!previous?.sets?.length) return false;
  let any = false;
  previous.sets.forEach((set, index) => {
    const weight = cleanText(set.weight);
    const reps = cleanText(set.reps);
    const hasChild = (set.pauses || []).some((item) => cleanText(item))
      || (set.drops || []).some(childFilled)
      || (set.cluster || []).some(childFilled);
    if (!weight && !reps && !hasChild) return;
    if (weight) {
      const from = set.unit || 'lb';
      const next = from === unit ? weight : convertWeight(weight, from, unit);
      setLoggedSet(logs, entry, exerciseName, index, 'weight', next || weight, now, unit);
    }
    if (reps) setLoggedSet(logs, entry, exerciseName, index, 'reps', reps, now, unit);
    (set.pauses || []).forEach((pause, pauseIndex) => {
      setLoggedPart(logs, entry, exerciseName, index, 'pause', pauseIndex, 'reps', pause, now, unit);
    });
    (set.drops || []).forEach((row, dropIndex) => {
      if (row.weight) setLoggedPart(logs, entry, exerciseName, index, 'drop', dropIndex, 'weight', row.weight, now, unit);
      if (row.reps) setLoggedPart(logs, entry, exerciseName, index, 'drop', dropIndex, 'reps', row.reps, now, unit);
    });
    (set.cluster || []).forEach((row, clusterIndex) => {
      if (row.weight) setLoggedPart(logs, entry, exerciseName, index, 'cluster', clusterIndex, 'weight', row.weight, now, unit);
      if (row.reps) setLoggedPart(logs, entry, exerciseName, index, 'cluster', clusterIndex, 'reps', row.reps, now, unit);
    });
    any = true;
  });
  return any;
}

export function historySeries(logs, exerciseName) {
  const target = normalizeName(exerciseName);
  const points = [];
  if (!target) return points;
  for (const session of Object.values(logs?.sessions || {})) {
    const date = performedDate(session);
    if (!date) continue;
    for (const [key, exercise] of Object.entries(session.exercises || {})) {
      const name = normalizeName(exercise?.name) || key;
      if (name !== target || exercise?.warmup === true) continue;
      const sets = (exercise.sets || []).map((set, index) => ({
        index,
        weight: String(set?.weight ?? ''),
        reps: String(set?.reps ?? ''),
        unit: set?.unit === 'kg' ? 'kg' : 'lb',
        rpe: String(set?.rpe ?? ''),
        drop: set?.drop === true,
        pauses: Array.isArray(set?.pauses) ? set.pauses.map((item) => String(item ?? '')) : [],
        cluster: Array.isArray(set?.cluster) ? set.cluster.map((row) => ({
          weight: String(row?.weight ?? ''),
          reps: String(row?.reps ?? ''),
          unit: row?.unit === 'kg' ? 'kg' : 'lb',
        })) : [],
        filled: filledSet(set),
      }));
      const working = sets.filter((set) => set.filled && !set.drop);
      if (!working.length) continue;
      let best = null;
      const consider = (weight, reps, unit) => {
        const estimate = estimated1RM(weight, reps);
        const asPounds = estimate == null
          ? Number(convertWeight(weight, unit, 'lb'))
          : Number(convertWeight(estimate, unit, 'lb'));
        if (!Number.isFinite(asPounds)) return;
        if (!best || asPounds > best.score) {
          best = { score: asPounds, e1rm: estimate, weight, reps, unit };
        }
      };
      for (const set of working) {
        if (cleanText(set.weight) || cleanText(set.reps)) consider(set.weight, set.reps, set.unit);
        for (const row of set.cluster || []) consider(row.weight, row.reps, row.unit || set.unit);
      }
      points.push({
        date,
        week: session.week,
        day: session.day,
        startedAt: session.startedAt || 0,
        sets,
        best,
      });
    }
  }
  points.sort((a, b) => a.date.localeCompare(b.date) || a.startedAt - b.startedAt || a.week - b.week || a.day - b.day);
  return points;
}

export function bestEffort(logs, exerciseName) {
  let best = null;
  for (const point of historySeries(logs, exerciseName)) {
    if (!point.best) continue;
    if (!best || point.best.score > best.score) {
      best = { ...point.best, date: point.date, week: point.week, day: point.day };
    }
  }
  return best;
}

function setIdentity(set) {
  return JSON.stringify({
    weight: String(set?.weight ?? ''),
    reps: String(set?.reps ?? ''),
    pauses: set?.pauses || [],
    drops: set?.drops || [],
    cluster: set?.cluster || [],
  });
}

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const source = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (char !== '\r') cell += char;
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const logs = emptyLogs();
  rows.slice(1).forEach((columns) => {
    if (columns.length < 9 || !columns[4]) return;
    const week = Number(columns[1]);
    const day = Number(columns[2]);
    const label = String(columns[5] || '');
    const match = /^(\d+)(?:\s+(pause|drop|cluster)\s+(\d+))?$/.exec(label);
    if (!match) return;
    const setIndex = Number(match[1]) - 1;
    const entry = { week, day };
    const session = ensureSession(logs, entry);
    if (columns[0]) session.date = columns[0];
    if (columns[8] === 'true') session.completed = true;
    const key = normalizeName(columns[4]);
    if (!session.exercises[key]) session.exercises[key] = { name: columns[4], sets: [] };
    const exercise = session.exercises[key];
    while (exercise.sets.length <= setIndex) exercise.sets.push({ weight: '', reps: '' });
    const set = exercise.sets[setIndex];
    const kind = match[2] || '';
    const partIndex = match[3] ? Number(match[3]) - 1 : 0;
    if (!kind) {
      set.weight = columns[6] || '';
      set.reps = columns[7] || '';
    } else if (kind === 'pause') {
      if (!Array.isArray(set.pauses)) set.pauses = [];
      while (set.pauses.length <= partIndex) set.pauses.push('');
      set.pauses[partIndex] = columns[7] || '';
    } else {
      const bucket = kind === 'drop' ? 'drops' : 'cluster';
      if (!Array.isArray(set[bucket])) set[bucket] = [];
      while (set[bucket].length <= partIndex) set[bucket].push({ weight: '', reps: '' });
      set[bucket][partIndex].weight = columns[6] || '';
      set[bucket][partIndex].reps = columns[7] || '';
    }
  });
  return logs;
}

export function sessionCount(logs) {
  return Object.values(logs?.sessions || {}).filter((session) => (
    session?.completed === true
    || Object.values(session?.exercises || {}).some((exercise) => (exercise?.sets || []).some(filledSet))
  )).length;
}

export function latestLogDate(logs) {
  let best = '';
  for (const session of Object.values(logs?.sessions || {})) {
    const date = performedDate(session);
    if (date > best) best = date;
  }
  return best;
}

/**
 * Add incoming sessions and sets. Never replace or delete what is already stored.
 * The same weight and reps text on an existing session is a duplicate and is skipped.
 */
export function mergeLogs(current, incoming) {
  const clone = structuredClone(migrateLogs(current).sessions);
  const extra = migrateLogs(incoming);
  let addedSessions = 0;
  let skippedSessions = 0;
  let addedSets = 0;
  let skippedSets = 0;
  for (const [id, incomingSession] of Object.entries(extra.sessions)) {
    if (!incomingSession || typeof incomingSession !== 'object') continue;
    if (!clone[id]) {
      clone[id] = structuredClone(incomingSession);
      addedSessions += 1;
      continue;
    }
    const local = clone[id];
    local.exercises = local.exercises && typeof local.exercises === 'object' ? local.exercises : {};
    let addedHere = 0;
    for (const [key, incomingExercise] of Object.entries(incomingSession.exercises || {})) {
      if (!incomingExercise || typeof incomingExercise !== 'object') continue;
      const nameKey = normalizeName(incomingExercise.name) || key;
      const localKey = local.exercises[key]
        ? key
        : Object.keys(local.exercises).find((item) => (normalizeName(local.exercises[item]?.name) || item) === nameKey);
      if (!localKey) {
        local.exercises[key] = structuredClone(incomingExercise);
        const count = (incomingExercise.sets || []).filter(filledSet).length;
        addedSets += count;
        addedHere += count;
        continue;
      }
      const localExercise = local.exercises[localKey];
      const sets = Array.isArray(localExercise.sets) ? localExercise.sets.map((set) => ({ ...set })) : [];
      const seen = new Set(sets.filter(filledSet).map(setIdentity));
      for (const set of incomingExercise.sets || []) {
        if (!filledSet(set)) continue;
        const identity = setIdentity(set);
        if (seen.has(identity)) {
          skippedSets += 1;
          continue;
        }
        sets.push(structuredClone(set));
        seen.add(identity);
        addedSets += 1;
        addedHere += 1;
      }
      localExercise.sets = sets;
      if (!localExercise.note && incomingExercise.note) localExercise.note = incomingExercise.note;
      if (!localExercise.name && incomingExercise.name) localExercise.name = incomingExercise.name;
    }
    if (!local.date && incomingSession.date) local.date = incomingSession.date;
    if (!local.startedAt && incomingSession.startedAt) local.startedAt = incomingSession.startedAt;
    if (!local.completed && incomingSession.completed) local.completed = true;
    if (!local.note && incomingSession.note) local.note = incomingSession.note;
    if (!local.workout && incomingSession.workout) local.workout = incomingSession.workout;
    if (addedHere === 0) skippedSessions += 1;
  }
  return { logs: { sessions: clone }, addedSessions, skippedSessions, addedSets, skippedSets };
}

export function mergeSummary(result) {
  const added = result.addedSets && result.addedSessions === 0
    ? `Added ${result.addedSets} sets`
    : result.addedSets
      ? `Added ${result.addedSessions} sessions and ${result.addedSets} sets`
      : `Added ${result.addedSessions} sessions`;
  const skipped = result.skippedSets
    ? `skipped ${result.skippedSessions} duplicates and ${result.skippedSets} duplicate sets`
    : `skipped ${result.skippedSessions} duplicates`;
  return `${added}, ${skipped}`;
}

export function parseHash(hash) {
  let raw = String(hash || '').replace(/^#/, '');
  try { raw = decodeURIComponent(raw); } catch { /* keep the raw fragment */ }
  const match = raw.match(/^k=([A-Za-z0-9_-]{8,128})(?:&(.*))?$/);
  if (match) {
    const route = match[2] && match[2].startsWith('/') ? match[2] : '/';
    return { key: match[1], route };
  }
  if (!raw) return { key: '', route: '/' };
  return { key: '', route: raw.startsWith('/') ? raw : `/${raw}` };
}
