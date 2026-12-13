import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const sample = JSON.parse(readFileSync(path.join(root, 'fixtures/sample-program.json'), 'utf8'));
const v2Logs = JSON.parse(readFileSync(path.join(root, 'fixtures/v2-logs.json'), 'utf8'));
const v2Raw = JSON.stringify(v2Logs);

function installClipboard(page, readText) {
  return page.addInitScript((reader) => {
    const clip = {
      writeText: async (text) => {
        window.__copied = text;
      },
      readText: async () => {
        if (reader === 'block') throw new Error('blocked');
        return window.__copied || reader || '';
      },
    };
    try {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clip });
    } catch {
      navigator.clipboard.writeText = clip.writeText;
      navigator.clipboard.readText = clip.readText;
    }
  }, readText);
}

test('v2 logs survive the upgrade and copy backup works in a browser tab', async ({ page }) => {
  await installClipboard(page, 'block');
  await page.addInitScript((payload) => {
    localStorage.setItem('liftlog.program.v1', payload.program);
    localStorage.setItem('liftlog.logs.v1', payload.logs);
    localStorage.setItem('liftlog.prefs.v1', JSON.stringify({ unit: 'lb', rpe: false, sound: true, notify: false }));
  }, { program: JSON.stringify(sample), logs: v2Raw });
  await page.goto('/#/day/1/1');
  await expect(page.locator('[data-exercise="sample exercise a"] input[data-field="weight"]').nth(0)).toHaveValue('185');
  await expect(page.locator('[data-exercise="sample exercise a"] input[data-field="weight"]').nth(1)).toHaveValue('175');
  await expect(page.getByTestId('rest-timer')).toHaveCount(0);
  await expect(page.locator('#update-banner')).toHaveText('Update available, tap to reload');
  await expect(page.locator('#update-banner')).toBeHidden();
  const stored = await page.evaluate(() => ({
    logs: localStorage.getItem('liftlog.logs.v1'),
    backup: localStorage.getItem('liftlog.backup.premigration.v1'),
  }));
  expect(stored.logs).toBe(v2Raw);
  expect(JSON.parse(stored.backup).logs).toBe(v2Raw);
  expect(JSON.parse(stored.backup).reason).toBe('before-v3');
  await page.reload();
  expect(await page.evaluate(() => localStorage.getItem('liftlog.logs.v1'))).toBe(v2Raw);

  await page.goto('/#/settings');
  await expect(page.getByTestId('log-count')).toHaveText('Logs on this device: 2 sessions, last on Oct 3, 2026');
  await page.getByRole('link', { name: 'Backup & transfer' }).click();
  await expect(page.getByRole('heading', { name: 'Backup & transfer' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy backup' })).toBeVisible();
  await page.getByRole('button', { name: 'Copy backup' }).click();
  const copied = await page.evaluate(() => window.__copied);
  expect(copied).toContain('"185"');
  expect(copied).toContain('"190"');
  expect(JSON.parse(copied).logs.sessions['1-1'].exercises['sample exercise a'].sets[1].reps).toBe('8');
  await page.goto('/#/settings');
  await expect(page.getByRole('button', { name: 'Download backup' })).toBeVisible();
  await expect(page.getByLabel('Choose backup JSON')).toBeVisible();
});

test('home-screen paste falls back to the text box and merge never overwrites', async ({ browser }) => {
  const brave = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const source = await brave.newPage();
  await installClipboard(source, 'block');
  await source.addInitScript((payload) => {
    localStorage.setItem('liftlog.program.v1', payload.program);
    localStorage.setItem('liftlog.logs.v1', payload.logs);
  }, { program: JSON.stringify(sample), logs: v2Raw });
  await source.goto('/#/transfer');
  await source.getByRole('button', { name: 'Copy backup' }).click();
  const copied = await source.evaluate(() => window.__copied);
  expect(copied).toContain('"185"');

  const home = await browser.newContext({ viewport: { width: 375, height: 812 } });
  await home.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { configurable: true, get: () => true });
    const clip = {
      writeText: async () => {},
      readText: async () => { throw new Error('blocked'); },
    };
    try {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clip });
    } catch {
      /* the paste button still falls back when readText is missing */
    }
  });
  const page = await home.newPage();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Backup & transfer' })).toBeVisible();
  await page.getByRole('button', { name: 'Paste backup' }).click();
  await expect(page.getByTestId('transfer-text')).toBeVisible();
  await page.getByTestId('transfer-text').fill(copied);
  await page.getByRole('button', { name: 'Restore pasted backup' }).click();
  await expect(page.getByTestId('transfer-summary')).toHaveText('Added 2 sessions, skipped 0 duplicates');
  await page.goto('/#/day/1/1');
  await expect(page.locator('input[data-field="weight"]').nth(0)).toHaveValue('185');
  await expect(page.locator('input[data-field="weight"]').nth(1)).toHaveValue('175');

  await page.goto('/#/transfer');
  await page.getByRole('button', { name: 'Paste backup' }).click();
  await page.getByTestId('transfer-text').fill(copied);
  await page.getByRole('button', { name: 'Restore pasted backup' }).click();
  await expect(page.getByTestId('transfer-summary')).toContainText('Added 0 sessions');
  await expect(page.getByTestId('transfer-summary')).toContainText('skipped');
  const once = await page.evaluate(() => {
    const logs = JSON.parse(localStorage.getItem('liftlog.logs.v1'));
    return logs.sessions['1-1'].exercises['sample exercise a'].sets.map((set) => set.weight);
  });
  expect(once).toEqual(['185', '175']);
  expect(await page.evaluate(() => localStorage.getItem('liftlog.backup.before-import.v1'))).toBeTruthy();

  const extra = structuredClone(v2Logs);
  extra.sessions['2-1'] = {
    week: 2,
    day: 1,
    date: '2026-10-08',
    startedAt: 30,
    completed: true,
    exercises: {
      'sample exercise a': { name: 'Sample Exercise A', sets: [{ weight: 'BW+25', reps: '12/10', unit: 'lb' }] },
    },
  };
  await page.getByTestId('transfer-text').fill(JSON.stringify({
    kind: 'lift-log-backup',
    version: 2,
    program: sample,
    logs: extra,
    prefs: { unit: 'lb', rpe: false },
  }));
  await page.getByRole('button', { name: 'Restore pasted backup' }).click();
  await expect(page.getByTestId('transfer-summary')).toContainText('Added 1 sessions');
  const both = await page.evaluate(() => JSON.parse(localStorage.getItem('liftlog.logs.v1')).sessions);
  expect(both['1-1'].exercises['sample exercise a'].sets.map((set) => set.weight)).toEqual(['185', '175']);
  expect(both['2-1'].exercises['sample exercise a'].sets[0]).toMatchObject({ weight: 'BW+25', reps: '12/10' });
  await brave.close();
  await home.close();
});

test('free text round-trips through the inputs, CSV, and file merge', async ({ page }) => {
  await page.addInitScript((program) => {
    localStorage.setItem('liftlog.program.v1', JSON.stringify(program));
  }, sample);
  await page.goto('/#/day/1/1');
  const card = page.locator('[data-exercise="sample exercise a"]');
  await card.locator('input[data-field="weight"]').nth(0).fill('BW+25');
  await card.locator('input[data-field="reps"]').nth(0).fill('12/10');
  await card.locator('input[data-field="weight"]').nth(1).fill('135+chains');
  await card.locator('input[data-field="reps"]').nth(1).fill('8-10');
  await card.getByRole('button', { name: 'Increase weight, set 1, Sample Exercise A' }).click();
  await expect(card.locator('input[data-field="weight"]').nth(0)).toHaveValue('BW+25');
  await card.getByRole('button', { name: 'Increase reps, set 2, Sample Exercise A' }).click();
  await expect(card.locator('input[data-field="reps"]').nth(1)).toHaveValue('9-10');
  await page.reload();
  await expect(card.locator('input[data-field="weight"]').nth(0)).toHaveValue('BW+25');
  await expect(card.locator('input[data-field="reps"]').nth(0)).toHaveValue('12/10');

  await page.goto('/#/settings');
  const [csvDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download CSV' }).click(),
  ]);
  const csv = readFileSync(await csvDownload.path(), 'utf8');
  expect(csv).toContain('BW+25');
  expect(csv).toContain('12/10');
  expect(csv).toContain('135+chains');
  expect(csv).toContain('9-10');
  const [jsonDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download backup' }).click(),
  ]);
  const backupPath = await jsonDownload.path();
  await page.goto('/#/day/1/1');
  await card.locator('input[data-field="weight"]').nth(2).fill('999');
  await page.goto('/#/settings');
  await page.locator('#backup-file').setInputFiles(backupPath);
  await expect(page.getByTestId('transfer-summary')).toContainText('skipped');
  await page.goto('/#/day/1/1');
  await expect(card.locator('input[data-field="weight"]').nth(0)).toHaveValue('BW+25');
  await expect(card.locator('input[data-field="reps"]').nth(0)).toHaveValue('12/10');
  const weights = await card.locator('input[data-field="weight"]').evaluateAll((nodes) => nodes.map((node) => node.value));
  expect(weights).toContain('999');
  expect(weights).toContain('135+chains');

  for (const width of [320, 375, 430]) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    expect(overflow).toBe(false);
    const size = await card.locator('input[data-field="weight"]').first().evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
    expect(size).toBeGreaterThanOrEqual(16);
    const target = await page.locator('.step').first().evaluate((node) => parseFloat(getComputedStyle(node).minHeight));
    expect(target).toBeGreaterThanOrEqual(44);
  }
});
