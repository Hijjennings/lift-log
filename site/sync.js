/** Off-device backup helpers. No DOM. Tokens stay in the caller’s memory. */

import { decryptEnvelope, encryptEnvelope, isEnvelope } from './crypto.js';
import { emptyLogs, migrateLogs, sessionCount } from './model.js';

export const PENDING_KEY = 'liftlog.sync.pending.v1';
export const LAST_BACKUP_KEY = 'liftlog.sync.last.v1';
export const DEFAULT_API = 'https://api.github.com';

export function sessionStamp(session) {
  const updated = Number(session?.updatedAt);
  if (Number.isFinite(updated) && updated > 0) return updated;
  const started = Number(session?.startedAt);
  if (Number.isFinite(started) && started > 0) return started;
  const date = session?.date;
  if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const parsed = Date.parse(`${date}T00:00:00Z`);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function cloneLogs(logs) {
  return { sessions: structuredClone(migrateLogs(logs).sessions) };
}

function filledCount(session) {
  let count = 0;
  for (const exercise of Object.values(session?.exercises || {})) {
    for (const set of exercise?.sets || []) {
      if (String(set?.weight ?? '').trim() || String(set?.reps ?? '').trim()) count += 1;
      count += (set?.pauses || []).filter((item) => String(item ?? '').trim()).length;
      count += (set?.drops || []).filter((row) => String(row?.weight ?? '').trim() || String(row?.reps ?? '').trim()).length;
      count += (set?.cluster || []).filter((row) => String(row?.weight ?? '').trim() || String(row?.reps ?? '').trim()).length;
    }
  }
  return count;
}

function additiveSession(local, remote) {
  const merged = structuredClone(local);
  merged.exercises = merged.exercises && typeof merged.exercises === 'object' ? merged.exercises : {};
  for (const [key, incoming] of Object.entries(remote?.exercises || {})) {
    if (!incoming || typeof incoming !== 'object') continue;
    if (!merged.exercises[key]) {
      merged.exercises[key] = structuredClone(incoming);
      continue;
    }
    const target = merged.exercises[key];
    const sets = Array.isArray(target.sets) ? target.sets.map((set) => ({ ...set })) : [];
    for (const set of incoming.sets || []) {
      const identity = JSON.stringify({
        weight: String(set?.weight ?? ''),
        reps: String(set?.reps ?? ''),
        pauses: set?.pauses || [],
        drops: set?.drops || [],
        cluster: set?.cluster || [],
      });
      const seen = sets.some((item) => JSON.stringify({
        weight: String(item?.weight ?? ''),
        reps: String(item?.reps ?? ''),
        pauses: item?.pauses || [],
        drops: item?.drops || [],
        cluster: item?.cluster || [],
      }) === identity);
      if (!seen) sets.push(structuredClone(set));
    }
    target.sets = sets;
    if (!target.note && incoming.note) target.note = incoming.note;
    if (!target.name && incoming.name) target.name = incoming.name;
  }
  if (!merged.date && remote?.date) merged.date = remote.date;
  if (!merged.startedAt && remote?.startedAt) merged.startedAt = remote.startedAt;
  if (!merged.completed && remote?.completed) merged.completed = true;
  if (!merged.note && remote?.note) merged.note = remote.note;
  if (!merged.workout && remote?.workout) merged.workout = remote.workout;
  merged.updatedAt = Math.max(sessionStamp(local), sessionStamp(remote)) || merged.updatedAt;
  return merged;
}

/**
 * Union by session ID. When both sides have a session, the newer timestamp wins.
 * Equal or missing timestamps keep both sides’ sets so nothing is dropped.
 */
export function mergeCloudLogs(localLogs, remoteLogs) {
  const local = migrateLogs(localLogs).sessions;
  const remote = migrateLogs(remoteLogs).sessions;
  const sessions = {};
  const ids = new Set([...Object.keys(local), ...Object.keys(remote)]);
  let addedFromRemote = 0;
  let keptLocal = 0;
  for (const id of ids) {
    const left = local[id];
    const right = remote[id];
    if (left && !right) {
      sessions[id] = structuredClone(left);
      keptLocal += 1;
      continue;
    }
    if (right && !left) {
      sessions[id] = structuredClone(right);
      addedFromRemote += 1;
      continue;
    }
    const leftStamp = sessionStamp(left);
    const rightStamp = sessionStamp(right);
    if (rightStamp > leftStamp) sessions[id] = structuredClone(right);
    else if (leftStamp > rightStamp) sessions[id] = structuredClone(left);
    else if (filledCount(right) > filledCount(left)) sessions[id] = additiveSession(right, left);
    else sessions[id] = additiveSession(left, right);
  }
  return { logs: { sessions }, addedFromRemote, keptLocal };
}

export function shouldWriteRemote(localLogs, remoteLogs) {
  const localCount = sessionCount(localLogs);
  const remoteCount = sessionCount(remoteLogs);
  if (localCount === 0 && remoteCount > 0) return false;
  if (localCount === 0 && remoteCount === 0) return false;
  return true;
}

export const DEFAULT_GIST_FILENAME = 'lift-log-backup.enc.json';

export function validateSyncConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const token = typeof raw.token === 'string' ? raw.token.trim() : '';
  if (!token) return null;
  const provider = raw.provider === 'github-repo' ? 'github-repo' : 'github-gist';
  if (provider === 'github-repo') {
    const owner = String(raw.owner || '').trim();
    const repo = String(raw.repo || '').trim();
    const path = String(raw.path || '').trim();
    if (!owner || !repo || !path) return null;
    const branch = String(raw.branch || '').trim();
    return {
      provider,
      owner,
      repo,
      path,
      branch,
      token,
      encryptBackup: raw.encryptBackup === true,
    };
  }
  const gistId = String(raw.gistId || '').trim();
  const filename = String(raw.filename || DEFAULT_GIST_FILENAME).trim() || DEFAULT_GIST_FILENAME;
  if (!gistId) return null;
  return {
    provider: 'github-gist',
    gistId,
    filename,
    token,
    encryptBackup: raw.encryptBackup !== false,
  };
}

export function formatBackupMessage(entry, date) {
  if (!entry) return date ? `Backup: Lift Log — ${date}` : 'Backup: Lift Log';
  const workout = String(entry.workout || '').trim();
  const label = workout
    ? `Week ${entry.week} Day ${entry.day} — ${workout}`
    : `Week ${entry.week} Day ${entry.day}`;
  return date ? `Backup: ${label}` : `Backup: ${label}`;
}

export function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(String(text ?? ''));
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

export function base64ToUtf8(value) {
  const cleaned = String(value ?? '').replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function encodeRepoPath(path) {
  return String(path || '').split('/').filter(Boolean).map(encodeURIComponent).join('/');
}

export function repoContentsUrl(config, apiBase = DEFAULT_API) {
  const root = String(apiBase || DEFAULT_API).replace(/\/$/, '');
  const path = encodeRepoPath(config.path);
  const url = `${root}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/contents/${path}`;
  return config.branch ? `${url}?ref=${encodeURIComponent(config.branch)}` : url;
}

export function gistUrl(config, apiBase = DEFAULT_API) {
  const root = String(apiBase || DEFAULT_API).replace(/\/$/, '');
  return `${root}/gists/${encodeURIComponent(config.gistId)}`;
}

export function buildRepoPutBody({ message, content, sha, branch }) {
  const body = {
    message: String(message || 'Backup: Lift Log'),
    content: utf8ToBase64(content),
  };
  if (sha) body.sha = sha;
  if (branch) body.branch = branch;
  return body;
}

export function buildGistPatchBody({ filename, content, description }) {
  const body = {
    files: {
      [filename]: { content: String(content ?? '') },
    },
  };
  if (description) body.description = String(description);
  return body;
}

export function githubHeaders(token) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
  };
}

export function backupPayload({ program, logs, prefs }) {
  return {
    kind: 'lift-log-backup',
    version: 2,
    exportedAt: new Date().toISOString(),
    program: program || null,
    logs: migrateLogs(logs),
    prefs: prefs && typeof prefs === 'object' ? prefs : null,
  };
}

export async function serializeBackup(payload, config, key) {
  if (config?.encryptBackup) {
    if (!key) throw new Error('Backup failed.');
    return JSON.stringify(await encryptEnvelope(payload, key));
  }
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export async function parseBackupText(text, config, key) {
  let data;
  try {
    data = JSON.parse(String(text || '').trim());
  } catch {
    throw new Error('Backup failed.');
  }
  if (isEnvelope(data)) {
    if (!key) throw new Error('Backup failed.');
    data = await decryptEnvelope(data, key);
  } else if (config?.encryptBackup) {
    throw new Error('Backup failed.');
  }
  if (!data || typeof data !== 'object') throw new Error('Backup failed.');
  const logs = data.logs && typeof data.logs === 'object' ? migrateLogs(data.logs) : emptyLogs();
  return {
    program: data.program && typeof data.program === 'object' ? data.program : null,
    logs,
    prefs: data.prefs && typeof data.prefs === 'object' ? data.prefs : null,
    exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : '',
  };
}

async function githubFetch(fetchImpl, url, options) {
  const response = await fetchImpl(url, options);
  return response;
}

export async function downloadRemote(config, { fetchImpl = fetch, apiBase = DEFAULT_API, key } = {}) {
  if (!config) return { missing: true, backup: null, sha: '' };
  if (config.provider === 'github-repo') {
    const response = await githubFetch(fetchImpl, repoContentsUrl(config, apiBase), {
      method: 'GET',
      headers: githubHeaders(config.token),
    });
    if (response.status === 404) return { missing: true, backup: null, sha: '' };
    if (!response.ok) throw new Error('Backup failed.');
    const body = await response.json();
    const text = body?.encoding === 'base64' ? base64ToUtf8(body.content) : String(body?.content || '');
    const backup = text.trim() ? await parseBackupText(text, config, key) : null;
    return { missing: false, backup, sha: body?.sha || '' };
  }
  const response = await githubFetch(fetchImpl, gistUrl(config, apiBase), {
    method: 'GET',
    headers: githubHeaders(config.token),
  });
  if (response.status === 404) return { missing: true, backup: null, sha: '' };
  if (!response.ok) throw new Error('Backup failed.');
  const body = await response.json();
  const file = body?.files?.[config.filename];
  const text = file?.content == null ? '' : String(file.content);
  const backup = text.trim() ? await parseBackupText(text, config, key) : null;
  return { missing: !file, backup, sha: '' };
}

export async function uploadRemote(config, content, { fetchImpl = fetch, apiBase = DEFAULT_API, message, sha } = {}) {
  if (config.provider === 'github-repo') {
    const response = await githubFetch(fetchImpl, repoContentsUrl(config, apiBase).replace(/\?.*$/, ''), {
      method: 'PUT',
      headers: githubHeaders(config.token),
      body: JSON.stringify(buildRepoPutBody({
        message,
        content,
        sha,
        branch: config.branch,
      })),
    });
    return response;
  }
  return githubFetch(fetchImpl, gistUrl(config, apiBase), {
    method: 'PATCH',
    headers: githubHeaders(config.token),
    body: JSON.stringify(buildGistPatchBody({ filename: config.filename, content, description: message })),
  });
}

/**
 * Fetch remote, merge, then write. Never overwrite a non-empty remote with empty local logs.
 */
export async function pushBackup({
  config,
  program,
  logs,
  prefs,
  key,
  message,
  fetchImpl = fetch,
  apiBase = DEFAULT_API,
} = {}) {
  if (!config) return { ok: false, skipped: true };
  const remote = await downloadRemote(config, { fetchImpl, apiBase, key });
  const remoteLogs = remote.backup?.logs || emptyLogs();
  if (!shouldWriteRemote(logs, remoteLogs)) {
    return { ok: true, skippedEmpty: true, logs: migrateLogs(logs), remoteLogs, prefs: remote.backup?.prefs || null };
  }
  const merged = mergeCloudLogs(logs, remoteLogs);
  if (!shouldWriteRemote(merged.logs, remoteLogs)) {
    return { ok: true, skippedEmpty: true, logs: merged.logs, remoteLogs, prefs: remote.backup?.prefs || null };
  }
  const payload = backupPayload({
    program: program || remote.backup?.program || null,
    logs: merged.logs,
    prefs: prefs || remote.backup?.prefs || null,
  });
  const content = await serializeBackup(payload, config, key);
  let response = await uploadRemote(config, content, {
    fetchImpl,
    apiBase,
    message: message || formatBackupMessage(null),
    sha: remote.sha,
  });
  if (config.provider === 'github-repo' && (response.status === 409 || response.status === 422)) {
    const again = await downloadRemote(config, { fetchImpl, apiBase, key });
    const retryLogs = mergeCloudLogs(merged.logs, again.backup?.logs || emptyLogs()).logs;
    if (!shouldWriteRemote(retryLogs, again.backup?.logs || emptyLogs())) {
      return { ok: true, skippedEmpty: true, logs: retryLogs, remoteLogs: again.backup?.logs || emptyLogs() };
    }
    const retryPayload = backupPayload({
      program: program || again.backup?.program || null,
      logs: retryLogs,
      prefs: prefs || again.backup?.prefs || null,
    });
    const retryContent = await serializeBackup(retryPayload, config, key);
    response = await uploadRemote(config, retryContent, {
      fetchImpl,
      apiBase,
      message: message || formatBackupMessage(null),
      sha: again.sha,
    });
    if (!response.ok) throw new Error('Backup failed.');
    return { ok: true, logs: retryLogs, remoteLogs: again.backup?.logs || emptyLogs(), prefs: retryPayload.prefs };
  }
  if (!response.ok) throw new Error('Backup failed.');
  return { ok: true, logs: merged.logs, remoteLogs, prefs: payload.prefs };
}

export function readPending(storage) {
  try {
    return storage.getItem(PENDING_KEY) === '1';
  } catch {
    return false;
  }
}

export function writePending(storage, pending) {
  try {
    if (pending) storage.setItem(PENDING_KEY, '1');
    else storage.removeItem(PENDING_KEY);
  } catch {
    /* a blocked store still leaves the in-memory session intact */
  }
}

export function readLastBackup(storage) {
  try {
    return storage.getItem(LAST_BACKUP_KEY) || '';
  } catch {
    return '';
  }
}

export function writeLastBackup(storage, iso) {
  try {
    if (iso) storage.setItem(LAST_BACKUP_KEY, iso);
  } catch {
    /* ignore */
  }
}

export function cloudStatus({ configured, online }) {
  if (!configured) return 'Not configured';
  if (!online) return 'Offline';
  return 'Connected';
}
