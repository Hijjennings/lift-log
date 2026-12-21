import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decryptEnvelope } from '../site/crypto.js';
import { encryptEnvelope } from '../site/crypto.js';
import { encryptProgram } from './encrypt.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const sample = JSON.parse(readFileSync(path.join(root, 'fixtures/sample-program.json'), 'utf8'));
const TOKEN = 'test-token-not-real';
const GIST_FILE = 'lift-log-backup.enc.json';

test.use({ serviceWorkers: 'block' });

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET,PUT,PATCH,POST,OPTIONS',
  };
}

function backupDoc(logs, extras = {}) {
  return {
    kind: 'lift-log-backup',
    version: 2,
    exportedAt: '2026-10-03T12:00:00.000Z',
    program: sample,
    logs,
    prefs: { unit: 'lb', rpe: false, sound: true, notify: false },
    ...extras,
  };
}

function loggedDay() {
  return {
    sessions: {
      '1-1': {
        week: 1,
        day: 1,
        date: '2026-10-01',
        startedAt: 10,
        updatedAt: 10,
        completed: true,
        exercises: {
          'sample exercise a': {
            name: 'Sample Exercise A',
            sets: [
              { weight: '185', reps: '8', unit: 'lb' },
              { weight: '175', reps: '8', unit: 'lb' },
            ],
          },
        },
      },
    },
  };
}

async function decryptBackup(text, key) {
  const data = JSON.parse(String(text || '').trim());
  if (data?.v === 1 && data?.alg === 'AES-256-GCM') return decryptEnvelope(data, key);
  return data;
}

async function openWithSync(page, { remote, repo = false } = {}) {
  const packed = await encryptProgram(sample);
  const config = repo
    ? {
      provider: 'github-repo',
      owner: 'example',
      repo: 'lift-log-backup',
      path: 'backup.json',
      branch: 'main',
      token: TOKEN,
      encryptBackup: false,
    }
    : {
      provider: 'github-gist',
      gistId: 'gist-test',
      filename: GIST_FILE,
      token: TOKEN,
      encryptBackup: true,
    };
  const syncEnc = (await encryptProgram(config, Buffer.from(packed.key, 'base64url'))).enc;
  await page.addInitScript((payload) => {
    window.__LIFTLOG_ENVELOPE__ = payload.program;
    window.__LIFTLOG_SYNC_ENVELOPE__ = payload.sync;
  }, { program: packed.enc, sync: syncEnc });

  const state = {
    remoteText: '',
    puts: [],
    gets: 0,
  };
  if (remote) {
    state.remoteText = repo
      ? `${JSON.stringify(remote, null, 2)}\n`
      : JSON.stringify(await encryptEnvelope(remote, packed.key));
  }

  await page.route('https://api.github.com/**', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: corsHeaders() });
      return;
    }
    const url = request.url();
    if (!repo) {
      if (request.method() === 'GET') {
        state.gets += 1;
        if (!state.remoteText) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: corsHeaders(),
            body: JSON.stringify({ files: {} }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: corsHeaders(),
          body: JSON.stringify({ files: { [GIST_FILE]: { content: state.remoteText } } }),
        });
        return;
      }
      if (request.method() === 'PATCH') {
        const body = request.postDataJSON();
        state.remoteText = body.files[GIST_FILE].content;
        state.puts.push(body);
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: corsHeaders(),
          body: JSON.stringify({ files: body.files }),
        });
        return;
      }
    }
    if (url.includes('/contents/')) {
      if (request.method() === 'GET') {
        state.gets += 1;
        if (!state.remoteText) {
          await route.fulfill({ status: 404, headers: corsHeaders(), body: '{}' });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: corsHeaders(),
          body: JSON.stringify({
            sha: `sha-${state.puts.length + 1}`,
            encoding: 'base64',
            content: Buffer.from(state.remoteText, 'utf8').toString('base64'),
          }),
        });
        return;
      }
      if (request.method() === 'PUT') {
        const body = request.postDataJSON();
        state.remoteText = Buffer.from(body.content, 'base64').toString('utf8');
        state.puts.push(body);
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: corsHeaders(),
          body: JSON.stringify({ content: { sha: `sha-${state.puts.length + 1}` } }),
        });
      }
    }
  });

  return { packed, state, config };
}

test('completing a workout day pushes an encrypted Secret Gist backup and shows confirmation', async ({ page }) => {
  const { packed, state } = await openWithSync(page);
  await page.goto(`/#k=${packed.key}&/day/1/1`);
  await expect(page.getByRole('heading', { name: 'Week 1 Day 1: Sample Push' })).toBeVisible();
  const card = page.locator('[data-exercise="sample exercise a"]');
  await card.locator('input[data-field="weight"]').nth(0).fill('135');
  await card.locator('input[data-field="reps"]').nth(0).fill('10');
  await page.getByRole('button', { name: 'Mark day complete' }).click();
  await expect(page.getByRole('button', { name: 'Completed · Undo' })).toBeVisible();
  await expect(page.locator('#sync-toast')).toHaveText('Backed up ✓');
  await expect.poll(() => state.puts.length).toBeGreaterThan(0);
  const put = state.puts.at(-1);
  expect(put.description).toBe('Backup: Week 1 Day 1 — Sample Push');
  const envelope = JSON.parse(put.files[GIST_FILE].content);
  expect(envelope.v).toBe(1);
  expect(envelope.alg).toBe('AES-256-GCM');
  expect(put.files[GIST_FILE].content.includes('"weight"')).toBe(false);
  expect(put.files[GIST_FILE].content.includes('Sample Exercise A')).toBe(false);
  const written = await decryptBackup(state.remoteText, packed.key);
  expect(written.logs.sessions['1-1'].completed).toBe(true);
  expect(written.logs.sessions['1-1'].exercises['sample exercise a'].sets[0]).toMatchObject({ weight: '135', reps: '10' });
  expect(JSON.stringify(put)).not.toContain(TOKEN);
  await page.goto(`/#k=${packed.key}&/transfer`);
  await expect(page.getByTestId('cloud-status')).toHaveText('Connected');
  await expect(page.getByRole('button', { name: 'Back up now' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Restore from cloud' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy backup' })).toBeVisible();
  await page.screenshot({ path: '/opt/cursor/artifacts/screenshot_cloud_backup_settings_iphone.png', scale: 'css' });
});

test('cleared localStorage restores sessions from the encrypted Secret Gist backup', async ({ page }) => {
  const remote = backupDoc(loggedDay());
  const { packed } = await openWithSync(page, { remote });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { configurable: true, get: () => true });
  });
  await page.goto(`/#k=${packed.key}`);
  await expect(page.locator('#sync-toast')).toContainText('Restored 1 sessions from cloud backup');
  await expect(page.getByRole('heading', { name: 'Backup & transfer' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Week 1 Day 2: Sample Pull' })).toBeVisible();
  await page.goto(`/#k=${packed.key}&/day/1/2`);
  const later = page.locator('[data-exercise="sample exercise a"]');
  await expect(later.getByTestId('last-time')).toContainText('Oct 1, 2026');
  await expect(later.getByTestId('last-time')).toHaveAttribute('data-fallback', 'true');
  await expect(later.getByTestId('last-time')).toContainText('Other workout');
  await expect(later.locator('[data-testid="prev-set"]').nth(0)).toContainText('185 lb × 8');
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('liftlog.logs.v1')));
  expect(stored.sessions['1-1'].exercises['sample exercise a'].sets[0].weight).toBe('185');
  await page.screenshot({ path: '/opt/cursor/artifacts/screenshot_cloud_restore_last_time_iphone.png', scale: 'css' });

  await page.evaluate(() => localStorage.clear());
  await page.goto(`/#k=${packed.key}&/day/1/2`);
  await expect(page.locator('[data-exercise="sample exercise a"] [data-testid="prev-set"]').nth(0)).toContainText('185 lb × 8');
  await expect(page.locator('[data-exercise="sample exercise a"]').getByTestId('last-time')).toContainText('Oct 1, 2026');
  await expect(page.getByRole('heading', { name: 'Backup & transfer' })).toHaveCount(0);
  expect(page.viewportSize()?.width).toBe(375);
});

test('offline day completion queues a pending Secret Gist sync and pushes when back online', async ({ page, context }) => {
  const { packed, state } = await openWithSync(page);
  await page.goto(`/#k=${packed.key}&/day/1/1`);
  await expect(page.getByRole('heading', { name: 'Week 1 Day 1: Sample Push' })).toBeVisible();
  await page.locator('[data-exercise="sample exercise a"] input[data-field="weight"]').nth(0).fill('95');
  await page.locator('[data-exercise="sample exercise a"] input[data-field="reps"]').nth(0).fill('8');
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Mark day complete' }).click();
  await expect(page.locator('#sync-toast')).toHaveText('Saved on phone · will back up when online');
  expect(await page.evaluate(() => localStorage.getItem('liftlog.sync.pending.v1'))).toBe('1');
  expect(state.puts.length).toBe(0);
  await context.setOffline(false);
  await expect.poll(() => state.puts.length).toBeGreaterThan(0);
  expect(JSON.parse(state.remoteText).alg).toBe('AES-256-GCM');
  expect(state.remoteText.includes('"weight"')).toBe(false);
  const written = await decryptBackup(state.remoteText, packed.key);
  expect(written.logs.sessions['1-1'].exercises['sample exercise a'].sets[0].weight).toBe('95');
  await expect.poll(async () => page.evaluate(() => localStorage.getItem('liftlog.sync.pending.v1'))).toBe(null);
});

test('never overwrites a non-empty encrypted Secret Gist backup when local is empty', async ({ page }) => {
  const remote = backupDoc(loggedDay());
  const { packed, state } = await openWithSync(page, { remote });
  await page.goto(`/#k=${packed.key}&/settings`);
  await expect(page.getByTestId('log-count')).toContainText('1 sessions');
  for (const put of state.puts) {
    const written = await decryptBackup(put.files[GIST_FILE].content, packed.key);
    expect(Object.keys(written.logs.sessions).length).toBeGreaterThan(0);
  }
  const still = await decryptBackup(state.remoteText, packed.key);
  expect(still.logs.sessions['1-1'].exercises['sample exercise a'].sets[0].weight).toBe('185');
  expect(JSON.parse(state.remoteText).alg).toBe('AES-256-GCM');
  expect(state.remoteText.includes('"sessions"')).toBe(false);

  await page.evaluate(() => {
    localStorage.setItem('liftlog.logs.v1', JSON.stringify({ sessions: {} }));
  });
  await page.goto(`/#k=${packed.key}&/transfer`);
  await expect(page.getByTestId('log-count')).toContainText('1 sessions');
  await page.getByRole('button', { name: 'Back up now' }).click();
  await expect.poll(async () => (await decryptBackup(state.remoteText, packed.key)).logs.sessions['1-1'].exercises['sample exercise a'].sets[0].weight).toBe('185');
  for (const put of state.puts) {
    const written = await decryptBackup(put.files[GIST_FILE].content, packed.key);
    expect(Object.keys(written.logs?.sessions || {}).length).toBeGreaterThan(0);
  }
});

test('missing sync.enc.json stays local-only and repo backup still works', async ({ page }) => {
  const { packed, state } = await openWithSync(page, { repo: true });
  await page.goto(`/#k=${packed.key}&/day/1/1`);
  await page.locator('[data-exercise="sample exercise a"] input[data-field="weight"]').nth(0).fill('120');
  await page.getByRole('button', { name: 'Mark day complete' }).click();
  await expect(page.locator('#sync-toast')).toHaveText('Backed up ✓');
  await expect.poll(() => state.puts.length).toBeGreaterThan(0);
  expect(state.puts.at(-1).message).toBe('Backup: Week 1 Day 1 — Sample Push');

  const plain = await encryptProgram(sample);
  await page.addInitScript((envelope) => {
    window.__LIFTLOG_ENVELOPE__ = envelope;
    window.__LIFTLOG_SYNC_ENVELOPE__ = null;
  }, plain.enc);
  await page.goto(`/#k=${plain.key}&/day/1/1`);
  await expect(page.getByRole('heading', { name: 'Week 1 Day 1: Sample Push' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});
