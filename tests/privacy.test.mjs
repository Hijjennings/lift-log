import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'path';

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    if (name === '.git' || name === 'node_modules' || name === 'test-results' || name === 'playwright-report') continue;
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) walk(path, acc);
    else acc.push(path);
  }
  return acc;
}

test('the repo has no plaintext program file', () => {
  const files = walk(new URL('..', import.meta.url).pathname);
  const names = files.map((file) => file.split('/').pop());
  assert.equal(names.includes('program.json'), false);
  assert.equal(names.includes('program.key'), false);
  assert.equal(names.includes('sync.json'), false);
  const siteJson = files.filter((file) => file.includes('/site/') && file.endsWith('.json')).map((file) => file.split('/').pop()).sort();
  assert.equal(siteJson.includes('program.enc.json'), true);
  assert.equal(siteJson.every((name) => name === 'program.enc.json' || name === 'sync.enc.json'), true);
  if (siteJson.includes('sync.enc.json')) {
    const raw = readFileSync(files.find((file) => file.endsWith('/site/sync.enc.json')), 'utf8');
    const envelope = JSON.parse(raw);
    assert.equal(envelope.v, 1);
    assert.equal(envelope.alg, 'AES-256-GCM');
    assert.equal(raw.includes('"token"'), false);
    assert.equal(raw.includes('ghp_'), false);
    assert.equal(raw.includes('github_pat_'), false);
  }
});

test('the repo never stores a GitHub token in plaintext site code', () => {
  const files = walk(new URL('..', import.meta.url).pathname);
  for (const file of files) {
    if (!/\.(js|mjs|json|html|md)$/.test(file)) continue;
    const raw = readFileSync(file, 'utf8');
    assert.equal(/ghp_[A-Za-z0-9]{20,}/.test(raw), false, file);
    assert.equal(/github_pat_[A-Za-z0-9_]{20,}/.test(raw), false, file);
  }
});
