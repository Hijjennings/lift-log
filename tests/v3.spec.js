import { expect, test } from '@playwright/test';
import { parseCsv } from '../site/model.js';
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
  await expect(page.locator('[data-exercise="sample exercise a"] [data-testid="cluster-row"]')).toHaveCount(6);
  await expect(page.locator('[data-exercise="sample exercise b"] [data-testid="cluster-row"]')).toHaveCount(0);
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

test('every weight, reps, and RPE field uses the full text keyboard', async ({ page }) => {
  await page.addInitScript((program) => {
    localStorage.setItem('liftlog.program.v1', JSON.stringify(program));
  }, sample);
  await page.goto('/#/settings');
  await page.getByRole('switch', { name: 'Log RPE' }).click();
  await page.goto('/#/day/1/1');
  const inputs = page.locator('input[data-field="weight"], input[data-field="reps"], input[data-field="rpe"]');
  await expect(inputs.first()).toBeVisible();
  const attrs = await inputs.evaluateAll((nodes) => nodes.map((node) => ({
    field: node.getAttribute('data-field'),
    type: node.getAttribute('type'),
    inputmode: node.getAttribute('inputmode'),
    pattern: node.getAttribute('pattern'),
    min: node.getAttribute('min'),
    max: node.getAttribute('max'),
    step: node.getAttribute('step'),
    autocapitalize: node.getAttribute('autocapitalize'),
    autocorrect: node.getAttribute('autocorrect'),
    spellcheck: node.getAttribute('spellcheck'),
  })));
  expect(attrs.length).toBeGreaterThan(0);
  expect(attrs.some((item) => item.field === 'weight')).toBe(true);
  expect(attrs.some((item) => item.field === 'reps')).toBe(true);
  expect(attrs.some((item) => item.field === 'rpe')).toBe(true);
  for (const attr of attrs) {
    expect(attr.type).toBe('text');
    expect(attr.inputmode === null || attr.inputmode === 'text').toBe(true);
    expect(attr.pattern).toBeNull();
    expect(attr.min).toBeNull();
    expect(attr.max).toBeNull();
    expect(attr.step).toBeNull();
    expect(attr.autocapitalize).toBe('off');
    expect(attr.autocorrect).toBe('off');
    expect(attr.spellcheck).toBe('false');
  }
  const card = page.locator('[data-exercise="sample exercise a"]');
  const weight = card.locator('input[data-field="weight"]').first();
  const reps = card.locator('input[data-field="reps"]').first();
  const rpe = card.locator('input[data-field="rpe"]').first();
  await weight.fill('BW+25');
  await reps.fill('12/10');
  await rpe.fill('8.5 easy');
  await weight.blur();
  await reps.blur();
  await rpe.blur();
  await expect(weight).toHaveValue('BW+25');
  await expect(reps).toHaveValue('12/10');
  await expect(rpe).toHaveValue('8.5 easy');
  const stored = await page.evaluate(() => {
    const logs = JSON.parse(localStorage.getItem('liftlog.logs.v1'));
    return logs.sessions['1-1'].exercises['sample exercise a'].sets[0];
  });
  expect(stored).toMatchObject({ weight: 'BW+25', reps: '12/10', rpe: '8.5 easy' });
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

test('double drop, rest-pause, and NxM cluster rows log, reload, and show last time', async ({ page }) => {
  const exercise = (name, sets, reps, notes) => ({ name, sets, reps, notes: notes || '' });
  const exercises = [
    exercise('Press', 4, ['Set 1: 10', 'Set 2: 12-15 Double Drop Set', 'Set 3: 6x4 Cluster']),
    exercise('Curl', 1, ['Set 2: 16 Rest Pause']),
    exercise('Row', 1, ['12-16 RP']),
    exercise('Carry', 1, ['10'], 'Do Not Rest Pause the warm-up'),
    exercise('Fly', 1, ['8 Triple Drop Set']),
    exercise('Swing', 3, ['6 X 4 Cluster']),
  ];
  const day = (number, workout) => ({ week: 1, day: number, workout, exercises });
  const program = { days: [day(1, 'Push 1'), day(2, 'Push 1'), day(3, 'Push 2')] };
  await page.addInitScript((payload) => {
    localStorage.setItem('liftlog.program.v1', JSON.stringify(payload));
  }, program);
  await page.goto('/#/day/1/1');
  const box = (root, name) => root.getByRole('textbox', { name, exact: true });
  const press = page.locator('[data-exercise="press"]');
  const blocks = press.locator('.set-block');
  await expect(blocks).toHaveCount(4);
  await expect(blocks.nth(0).locator('[data-testid="drop-row"]')).toHaveCount(0);
  await expect(blocks.nth(1).locator('[data-testid="drop-row"]')).toHaveCount(2);
  await expect(blocks.nth(2).locator('[data-testid="cluster-row"]')).toHaveCount(6);
  await expect(blocks.nth(2).locator('input[data-field="weight"]')).toHaveCount(6);
  await expect(blocks.nth(2).locator('input[data-field="reps"]')).toHaveCount(6);
  await expect(blocks.nth(2).locator('.rep-label').first()).toHaveText('4');
  await expect(blocks.nth(3).locator('[data-testid="drop-row"]')).toHaveCount(0);
  await expect(blocks.nth(3).locator('[data-testid="cluster-row"]')).toHaveCount(0);
  await expect(box(blocks.nth(3), 'Weight, set 4, Press')).toBeVisible();
  const curl = page.locator('[data-exercise="curl"]');
  const row = page.locator('[data-exercise="row"]');
  const carry = page.locator('[data-exercise="carry"]');
  await expect(curl.locator('[data-testid="pause-row"]')).toHaveCount(1);
  await expect(row.locator('[data-testid="pause-row"]')).toHaveCount(1);
  await expect(carry.locator('[data-testid="pause-row"]')).toHaveCount(0);
  await expect(carry.getByRole('button', { name: '+ pause' })).toHaveCount(0);
  await expect(page.locator('[data-exercise="fly"] [data-testid="drop-row"]')).toHaveCount(3);
  const swing = page.locator('[data-exercise="swing"]');
  await expect(swing.locator('.set-block').nth(0).locator('[data-testid="cluster-row"]')).toHaveCount(6);
  await expect(swing.locator('.set-block').nth(1).locator('[data-testid="cluster-row"]')).toHaveCount(0);
  await expect(swing.locator('.set-block').nth(2).locator('[data-testid="cluster-row"]')).toHaveCount(0);

  await box(press, 'Weight, set 2, Press').fill('135');
  await box(press, 'Reps, set 2, Press').fill('12');
  await box(press, 'Drop 1 weight, set 2, Press').fill('95');
  await box(press, 'Drop 1 reps, set 2, Press').fill('8');
  await box(press, 'Drop 2 weight, set 2, Press').fill('75');
  await box(press, 'Drop 2 reps, set 2, Press').fill('6');
  await box(press, 'Cluster 1 weight, set 3, Press').fill('100');
  await box(press, 'Cluster 1 reps, set 3, Press').fill('4');
  await box(press, 'Cluster 6 weight, set 3, Press').fill('90');
  await box(press, 'Cluster 6 reps, set 3, Press').fill('4');
  await box(curl, 'Weight, set 1, Curl').fill('50');
  await box(curl, 'Reps, set 1, Curl').fill('10');
  await box(curl, 'After pause 1, set 1, Curl').fill('6');
  await curl.getByRole('button', { name: '+ pause' }).click();
  await expect(curl.locator('[data-testid="pause-row"]')).toHaveCount(2);
  await box(curl, 'After pause 2, set 1, Curl').fill('4');
  await box(row, 'Weight, set 1, Row').fill('40');
  await box(row, 'Reps, set 1, Row').fill('8');
  await box(row, 'After pause 1, set 1, Row').fill('3');

  await page.reload();
  await expect(box(press, 'Drop 2 weight, set 2, Press')).toHaveValue('75');
  await expect(box(press, 'Cluster 6 reps, set 3, Press')).toHaveValue('4');
  await expect(box(curl, 'After pause 2, set 1, Curl')).toHaveValue('4');
  await expect(box(row, 'After pause 1, set 1, Row')).toHaveValue('3');
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('liftlog.logs.v1')));
  expect(stored.sessions['1-1'].exercises.press.sets[1].drops[1]).toMatchObject({ weight: '75', reps: '6' });
  expect(stored.sessions['1-1'].exercises.press.sets[2].cluster[5]).toMatchObject({ weight: '90', reps: '4' });
  expect(stored.sessions['1-1'].exercises.curl.sets[0].pauses).toEqual(['6', '4']);
  expect(stored.sessions['1-1'].exercises.press.sets[0].drops).toBeUndefined();
  expect(stored.sessions['1-1'].exercises.press.sets[0].cluster).toBeUndefined();
  await press.locator('[data-testid="cluster-row"]').first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: '/opt/cursor/artifacts/screenshot_cluster_rows_iphone.png', scale: 'css' });

  await page.goto('/#/day/1/2');
  await expect(press.getByTestId('last-time')).toContainText('Last time');
  await expect(press.getByTestId('last-time')).toHaveAttribute('data-fallback', 'false');
  await expect(press.locator('[data-cluster-index="0"] [data-testid="cluster-last"]')).toContainText('100 lb × 4');
  await expect(press.locator('[data-cluster-index="5"] [data-testid="cluster-last"]')).toContainText('90 lb × 4');
  await expect(press.locator('[data-drop-index="0"] [data-testid="drop-last"]')).toContainText('95 lb × 8');
  await expect(press.locator('[data-drop-index="1"] [data-testid="drop-last"]')).toContainText('75 lb × 6');
  await expect(curl.locator('[data-testid="prev-set"]').first()).toContainText('50 lb × 10 + 6 + 4');
  await expect(row.locator('[data-testid="prev-set"]').first()).toContainText('40 lb × 8 + 3');
  await press.locator('[data-cluster-index="0"]').scrollIntoViewIfNeeded();
  await page.screenshot({ path: '/opt/cursor/artifacts/screenshot_cluster_last_iphone.png', scale: 'css' });

  await page.goto('/#/day/1/3');
  await expect(press.getByTestId('last-time')).toContainText('Other workout');
  await expect(press.getByTestId('last-time')).toHaveAttribute('data-fallback', 'true');

  await page.goto('/#/settings');
  const [csvDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download CSV' }).click(),
  ]);
  const csv = readFileSync(await csvDownload.path(), 'utf8');
  expect(csv.split('\n')[0]).toBe('date,week,day,workout,exercise,set,weight,reps,completed_day');
  expect(csv).toContain('Press,2 drop 1,95,8,');
  expect(csv).toContain('Press,2 drop 2,75,6,');
  expect(csv).toContain('Press,3 cluster 1,100,4,');
  expect(csv).toContain('Press,3 cluster 6,90,4,');
  expect(csv).toContain('Curl,1 pause 1,50,6,');
  expect(csv).toContain('Curl,1 pause 2,50,4,');
  const restored = parseCsv(csv);
  expect(restored.sessions['1-1'].exercises.press.sets[2].cluster[0]).toMatchObject({ weight: '100', reps: '4' });
  expect(restored.sessions['1-1'].exercises.press.sets[2].cluster[5]).toMatchObject({ weight: '90', reps: '4' });
  expect(restored.sessions['1-1'].exercises.press.sets[1].drops[1]).toMatchObject({ weight: '75', reps: '6' });
  expect(restored.sessions['1-1'].exercises.curl.sets[0].pauses).toEqual(['6', '4']);
});
