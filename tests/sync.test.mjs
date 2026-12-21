import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { decryptEnvelope, encryptEnvelope } from '../site/crypto.js';
import { emptyLogs, sessionCount } from '../site/model.js';
import {
  DEFAULT_GIST_FILENAME,
  backupPayload,
  buildGistPatchBody,
  buildRepoPutBody,
  cloudStatus,
  downloadRemote,
  formatBackupMessage,
  mergeCloudLogs,
  parseBackupText,
  pushBackup,
  readPending,
  serializeBackup,
  sessionStamp,
  shouldWriteRemote,
  validateSyncConfig,
  writePending,
} from '../site/sync.js';
import { encryptProgram } from './encrypt.mjs';

const repoConfig = {
  provider: 'github-repo',
  owner: 'example',
  repo: 'lift-log-backup',
  path: 'backup.json',
  branch: 'main',
  token: 'test-token-not-real',
  encryptBackup: false,
};

const gistConfig = {
  provider: 'github-gist',
  gistId: 'abc123',
  filename: 'lift-log-backup.enc.json',
  token: 'test-token-not-real',
  encryptBackup: true,
};

function session(id, weight, stamp, extra = {}) {
  const [week, day] = id.split('-').map(Number);
  return {
    week,
    day,
    date: '2026-10-01',
    startedAt: stamp,
    updatedAt: stamp,
    completed: true,
    exercises: {
      'sample exercise a': { name: 'Sample Exercise A', sets: [{ weight, reps: '8', unit: 'lb' }] },
    },
    ...extra,
  };
}

function memoryStorage(seed = {}) {
  const data = { ...seed };
  return {
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => { data[key] = String(value); },
    removeItem: (key) => { delete data[key]; },
  };
}

function gistStore(initial = '') {
  let stored = initial;
  const patches = [];
  const fetchImpl = async (url, options = {}) => {
    const method = options.method || 'GET';
    if (method === 'GET') {
      if (!stored) {
        return { ok: true, status: 200, json: async () => ({ files: {} }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ files: { [gistConfig.filename]: { content: stored } } }),
      };
    }
    const body = JSON.parse(options.body);
    stored = body.files[gistConfig.filename].content;
    patches.push(body);
    return { ok: true, status: 200, json: async () => ({ files: body.files }) };
  };
  return {
    fetchImpl,
    patches,
    get stored() { return stored; },
    set stored(value) { stored = value; },
  };
}

test('sync config encrypts with the same AES-256-GCM envelope as the program', async () => {
  const packed = await encryptProgram({ days: [] });
  const envelope = await encryptEnvelope(gistConfig, packed.key);
  assert.equal(envelope.v, 1);
  assert.equal(envelope.alg, 'AES-256-GCM');
  assert.equal(Object.keys(envelope).sort().join(','), 'alg,ct,iv,v');
  const roundTrip = await decryptEnvelope(envelope, packed.key);
  assert.equal(roundTrip.provider, 'github-gist');
  assert.equal(roundTrip.token, gistConfig.token);
  assert.equal(roundTrip.encryptBackup, true);
});

test('encrypt-sync-config helper writes a Secret Gist envelope with defaults', async () => {
  const packed = await encryptProgram({ ping: true });
  const dir = mkdtempSync(join(tmpdir(), 'liftlog-sync-'));
  const keyFile = join(dir, 'program.key');
  const configFile = join(dir, 'sync.json');
  const outFile = join(dir, 'sync.enc.json');
  writeFileSync(keyFile, `${packed.key}\n`);
  writeFileSync(configFile, JSON.stringify({
    gistId: 'abc123',
    token: gistConfig.token,
  }));
  const result = spawnSync(process.execPath, [
    'scripts/encrypt-sync-config.mjs',
    '--key-file', keyFile,
    '--in', configFile,
    '--out', outFile,
  ], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const raw = readFileSync(outFile, 'utf8');
  assert.equal(raw.includes(gistConfig.token), false);
  assert.equal(raw.includes('github-gist'), false);
  const envelope = JSON.parse(raw);
  const decoded = await decryptEnvelope(envelope, packed.key);
  assert.equal(decoded.provider, 'github-gist');
  assert.equal(decoded.gistId, 'abc123');
  assert.equal(decoded.filename, 'lift-log-backup.enc.json');
  assert.equal(decoded.encryptBackup, true);
});

test('gist defaults encrypt backups and fill the encrypted filename', () => {
  const config = validateSyncConfig({ gistId: 'abc123', token: 'x' });
  assert.equal(config.provider, 'github-gist');
  assert.equal(config.filename, DEFAULT_GIST_FILENAME);
  assert.equal(config.encryptBackup, true);
  assert.equal(validateSyncConfig(repoConfig).encryptBackup, false);
  assert.equal(validateSyncConfig({ provider: 'github-gist', token: 'x' }), null);
});

test('cloud merge unions sessions and newer timestamps win', () => {
  const local = { sessions: { '1-1': session('1-1', '100', 10), '1-2': session('1-2', '110', 40) } };
  const remote = { sessions: { '1-1': session('1-1', '185', 30), '2-1': session('2-1', '200', 20) } };
  const merged = mergeCloudLogs(local, remote);
  assert.equal(merged.logs.sessions['1-1'].exercises['sample exercise a'].sets[0].weight, '185');
  assert.equal(merged.logs.sessions['1-2'].exercises['sample exercise a'].sets[0].weight, '110');
  assert.equal(merged.logs.sessions['2-1'].exercises['sample exercise a'].sets[0].weight, '200');
  assert.equal(sessionStamp(merged.logs.sessions['1-1']), 30);
});

test('never overwrite a non-empty remote backup with empty local logs', () => {
  const remote = { sessions: { '1-1': session('1-1', '185', 10) } };
  assert.equal(shouldWriteRemote(emptyLogs(), remote), false);
  assert.equal(shouldWriteRemote({ sessions: { '1-1': session('1-1', '100', 11) } }, remote), true);
  assert.equal(sessionCount(emptyLogs()), 0);
});

test('offline pending flag retries from storage', () => {
  const storage = memoryStorage();
  assert.equal(readPending(storage), false);
  writePending(storage, true);
  assert.equal(readPending(storage), true);
  writePending(storage, false);
  assert.equal(readPending(storage), false);
  assert.equal(cloudStatus({ configured: false, online: true }), 'Not configured');
  assert.equal(cloudStatus({ configured: true, online: false }), 'Offline');
  assert.equal(cloudStatus({ configured: true, online: true }), 'Connected');
});

test('github repo and gist payload formatting', () => {
  assert.equal(
    formatBackupMessage({ week: 3, day: 2, workout: 'Push 2' }),
    'Backup: Week 3 Day 2 — Push 2',
  );
  const put = buildRepoPutBody({
    message: 'Backup: Week 3 Day 2 — Push 2',
    content: '{"kind":"lift-log-backup"}\n',
    sha: 'abc',
    branch: 'main',
  });
  assert.equal(put.message, 'Backup: Week 3 Day 2 — Push 2');
  assert.equal(put.sha, 'abc');
  assert.equal(put.branch, 'main');
  assert.equal(Buffer.from(put.content, 'base64').toString('utf8'), '{"kind":"lift-log-backup"}\n');
  const patch = buildGistPatchBody({
    filename: 'lift-log-backup.enc.json',
    content: '{"v":1}',
    description: 'Backup: Week 3 Day 2 — Push 2',
  });
  assert.equal(patch.files['lift-log-backup.enc.json'].content, '{"v":1}');
  assert.equal(patch.description, 'Backup: Week 3 Day 2 — Push 2');
});

test('encrypted gist push merges remote sessions and refuses an empty overwrite', async () => {
  const packed = await encryptProgram({ days: [] });
  const remoteBackup = backupPayload({
    program: { days: [{ week: 1, day: 1, exercises: [] }] },
    logs: { sessions: { '1-1': session('1-1', '185', 10) } },
    prefs: { unit: 'lb' },
  });
  const store = gistStore(await serializeBackup(remoteBackup, gistConfig, packed.key));
  assert.equal(store.stored.includes('"sessions"'), false);
  assert.equal(JSON.parse(store.stored).alg, 'AES-256-GCM');

  const skipped = await pushBackup({
    config: gistConfig,
    logs: emptyLogs(),
    key: packed.key,
    fetchImpl: store.fetchImpl,
    apiBase: 'https://api.github.test',
  });
  assert.equal(skipped.skippedEmpty, true);
  assert.equal(store.patches.length, 0);
  const kept = await parseBackupText(store.stored, gistConfig, packed.key);
  assert.equal(kept.logs.sessions['1-1'].exercises['sample exercise a'].sets[0].weight, '185');

  const pushed = await pushBackup({
    config: gistConfig,
    program: remoteBackup.program,
    logs: { sessions: { '1-2': session('1-2', '95', 50) } },
    prefs: { unit: 'lb' },
    key: packed.key,
    message: formatBackupMessage({ week: 1, day: 2, workout: 'Sample Pull' }),
    fetchImpl: store.fetchImpl,
    apiBase: 'https://api.github.test',
  });
  assert.equal(pushed.ok, true);
  assert.equal(store.patches.length, 1);
  assert.equal(store.patches[0].description, 'Backup: Week 1 Day 2 — Sample Pull');
  assert.equal(store.stored.includes('"sessions"'), false);
  assert.equal(JSON.parse(store.stored).alg, 'AES-256-GCM');
  const written = await parseBackupText(store.stored, gistConfig, packed.key);
  assert.equal(written.logs.sessions['1-1'].exercises['sample exercise a'].sets[0].weight, '185');
  assert.equal(written.logs.sessions['1-2'].exercises['sample exercise a'].sets[0].weight, '95');
});

test('gist download decrypts the Secret Gist backup', async () => {
  const packed = await encryptProgram({ days: [] });
  const payload = backupPayload({
    program: { days: [{ week: 1, day: 1, exercises: [] }] },
    logs: { sessions: { '1-1': session('1-1', 'BW', 9) } },
    prefs: { unit: 'lb' },
  });
  const content = await serializeBackup(payload, gistConfig, packed.key);
  assert.equal(content.includes('"sessions"'), false);
  const parsed = await parseBackupText(content, gistConfig, packed.key);
  assert.equal(parsed.logs.sessions['1-1'].exercises['sample exercise a'].sets[0].weight, 'BW');

  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ files: { 'lift-log-backup.enc.json': { content } } }),
  });
  const remote = await downloadRemote(gistConfig, {
    fetchImpl,
    apiBase: 'https://api.github.test',
    key: packed.key,
  });
  assert.equal(remote.backup.logs.sessions['1-1'].completed, true);
});

test('a missing gist file is treated as empty, not an error', async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ files: {} }) });
  const remote = await downloadRemote(gistConfig, {
    fetchImpl,
    apiBase: 'https://api.github.test',
    key: 'A'.repeat(43),
  });
  assert.equal(remote.missing, true);
  assert.equal(remote.backup, null);
});

test('repo backend still refuses an empty overwrite', async () => {
  const remoteBackup = backupPayload({
    program: { days: [{ week: 1, day: 1, exercises: [] }] },
    logs: { sessions: { '1-1': session('1-1', '185', 10) } },
    prefs: { unit: 'lb' },
  });
  let stored = `${JSON.stringify(remoteBackup, null, 2)}\n`;
  let puts = 0;
  const fetchImpl = async (url, options = {}) => {
    if ((options.method || 'GET') === 'GET') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          sha: 'sha-1',
          encoding: 'base64',
          content: Buffer.from(stored, 'utf8').toString('base64'),
        }),
      };
    }
    puts += 1;
    stored = Buffer.from(JSON.parse(options.body).content, 'base64').toString('utf8');
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const skipped = await pushBackup({
    config: repoConfig,
    logs: emptyLogs(),
    fetchImpl,
    apiBase: 'https://api.github.test',
  });
  assert.equal(skipped.skippedEmpty, true);
  assert.equal(puts, 0);
});
