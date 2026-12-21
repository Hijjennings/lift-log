/** Decrypt program.enc.json and sync.enc.json in the browser. The key stays on this device. */

export function base64UrlToBytes(value) {
  try {
    const text = String(value ?? '').trim();
    if (!text || /[^A-Za-z0-9_-]/.test(text)) return null;
    const padded = text + '='.repeat((4 - (text.length % 4)) % 4);
    const binary = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

export function bytesToBase64Url(bytes) {
  let binary = '';
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < view.length; i += 1) binary += String.fromCharCode(view[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function isEnvelope(value) {
  return Boolean(
    value
    && typeof value === 'object'
    && value.v === 1
    && value.alg === 'AES-256-GCM'
    && typeof value.iv === 'string'
    && typeof value.ct === 'string',
  );
}

async function importAesKey(keyText, usage) {
  if (!globalThis.crypto?.subtle) throw new Error('Unable to unlock.');
  const keyBytes = base64UrlToBytes(keyText);
  if (!keyBytes || keyBytes.length !== 32) throw new Error('Unable to unlock.');
  return crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, [usage]);
}

/** AES-256-GCM envelope `{v:1, alg, iv, ct}`, raw 32-byte key, no AAD. */
export async function decryptEnvelope(envelope, keyText) {
  if (!isEnvelope(envelope)) throw new Error('Unable to unlock.');
  const iv = base64UrlToBytes(envelope.iv);
  const ciphertext = base64UrlToBytes(envelope.ct);
  if (!iv || iv.length !== 12 || !ciphertext || ciphertext.length <= 16) {
    throw new Error('Unable to unlock.');
  }
  try {
    const cryptoKey = await importAesKey(keyText, 'decrypt');
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, tagLength: 128 },
      cryptoKey,
      ciphertext,
    );
    return JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw new Error('Unable to unlock.');
  }
}

export async function encryptEnvelope(data, keyText) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cryptoKey = await importAesKey(keyText, 'encrypt');
  const plain = new TextEncoder().encode(JSON.stringify(data));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, tagLength: 128 },
    cryptoKey,
    plain,
  ));
  return {
    v: 1,
    alg: 'AES-256-GCM',
    iv: bytesToBase64Url(iv),
    ct: bytesToBase64Url(ciphertext),
  };
}

export async function decryptProgram(envelope, keyText) {
  try {
    return await decryptEnvelope(envelope, keyText);
  } catch {
    throw new Error('Unable to unlock the program.');
  }
}
