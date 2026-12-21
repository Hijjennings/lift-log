#!/usr/bin/env node
/**
 * Encrypt a GitHub sync config into site/sync.enc.json.
 * Never commit the key file, the plaintext config, or a sync.enc.json that holds real credentials.
 *
 * Secret Gist (default):
 *   { "provider": "github-gist", "gistId", "filename": "lift-log-backup.enc.json", "token", "encryptBackup": true }
 *
 *   node scripts/encrypt-sync-config.mjs --key-file program.key --in sync.json --out site/sync.enc.json
 *   cat sync.json | node scripts/encrypt-sync-config.mjs --key-file program.key
 */
import { webcrypto } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { stdin } from 'node:process';

const DEFAULT_GIST_FILENAME = 'lift-log-backup.enc.json';

function usage(message) {
  if (message) console.error(message);
  console.error('Usage: node scripts/encrypt-sync-config.mjs --key-file <path> [--in <json>] [--out <path>]');
  process.exit(1);
}

function argValue(flag) {
  const index = process.argv.indexOf(flag);
  if (index === -1) return '';
  return process.argv[index + 1] || '';
}

function bytesToBase64Url(bytes) {
  return Buffer.from(bytes).toString('base64url');
}

function readKey(path) {
  const text = readFileSync(path, 'utf8').trim();
  if (!/^[A-Za-z0-9_-]+$/.test(text)) usage('Key file must contain a raw base64url key.');
  const key = Buffer.from(text, 'base64url');
  if (key.length !== 32) usage('Key file must contain a 32-byte base64url key.');
  return key;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function encrypt(plain, keyBytes) {
  const cryptoKey = await webcrypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt']);
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(await webcrypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    cryptoKey,
    new TextEncoder().encode(plain),
  ));
  return {
    v: 1,
    alg: 'AES-256-GCM',
    iv: bytesToBase64Url(iv),
    ct: bytesToBase64Url(ciphertext),
  };
}

function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) usage('Sync config must be a JSON object.');
  const provider = raw.provider == null || raw.provider === '' ? 'github-gist' : raw.provider;
  if (provider !== 'github-repo' && provider !== 'github-gist') {
    usage('Sync config provider must be github-gist or github-repo.');
  }
  const token = typeof raw.token === 'string' ? raw.token.trim() : '';
  if (!token) usage('Sync config needs a token.');
  if (provider === 'github-repo') {
    const owner = String(raw.owner || '').trim();
    const repo = String(raw.repo || '').trim();
    const path = String(raw.path || '').trim();
    if (!owner || !repo || !path) usage('github-repo config needs owner, repo, and path.');
    return {
      provider,
      owner,
      repo,
      path,
      branch: String(raw.branch || '').trim() || undefined,
      token,
      encryptBackup: raw.encryptBackup === true,
    };
  }
  const gistId = String(raw.gistId || '').trim();
  if (!gistId) usage('github-gist config needs a gistId.');
  return {
    provider: 'github-gist',
    gistId,
    filename: String(raw.filename || DEFAULT_GIST_FILENAME).trim() || DEFAULT_GIST_FILENAME,
    token,
    encryptBackup: raw.encryptBackup !== false,
  };
}

const keyFile = argValue('--key-file') || process.argv[2] || '';
const inputPath = argValue('--in') || (process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : '');
const outputPath = argValue('--out') || '';
if (!keyFile || keyFile.startsWith('--')) usage();

const keyBytes = readKey(keyFile);
const raw = inputPath ? readFileSync(inputPath, 'utf8') : await readStdin();
let parsed;
try {
  parsed = JSON.parse(String(raw).replace(/^\uFEFF/, '').trim());
} catch {
  usage('Sync config must be valid JSON.');
}
const config = normalizeConfig(parsed);

const envelope = await encrypt(JSON.stringify(config), keyBytes);
const text = `${JSON.stringify(envelope, null, 2)}\n`;
if (outputPath) writeFileSync(outputPath, text);
else process.stdout.write(text);
