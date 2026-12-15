import { decodeBase64Url, encodeBase64Url } from 'jsr:@std/encoding@1/base64url';

const enc = new TextEncoder();

async function hmacKey(secret: string): Promise<CryptoKey> {
  return await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

/**
 * Constant-time string comparison via HMAC-SHA256 digest comparison (eliminates length leakage).
 */
export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const key = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const [da, db] = await Promise.all([
    crypto.subtle.sign('HMAC', key, enc.encode(a)),
    crypto.subtle.sign('HMAC', key, enc.encode(b)),
  ]);
  const ba = new Uint8Array(da);
  const bb = new Uint8Array(db);
  if (ba.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ba.length; i++) diff |= ba[i] ^ bb[i];
  return diff === 0;
}

export async function signToken(
  secret: string,
  ttlDays = 30,
  nowMs = Date.now(),
): Promise<{ token: string; expiresAt: string }> {
  const expSec = Math.floor(nowMs / 1000) + ttlDays * 86_400;
  const nonceBytes = new Uint8Array(12);
  crypto.getRandomValues(nonceBytes);
  const nonce = encodeBase64Url(nonceBytes);
  const payload = `v1.${expSec}.${nonce}`;
  const key = await hmacKey(secret);
  const sigBuf = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
  const sig = encodeBase64Url(new Uint8Array(sigBuf));
  return {
    token: `${payload}.${sig}`,
    expiresAt: new Date(expSec * 1000).toISOString(),
  };
}

export async function verifyToken(
  token: string,
  secret: string,
  nowMs = Date.now(),
): Promise<boolean> {
  if (!token || !secret) return false;
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return false;
  const expSec = Number(parts[1]);
  if (!Number.isFinite(expSec) || expSec <= Math.floor(nowMs / 1000)) return false;

  const payload = `${parts[0]}.${parts[1]}.${parts[2]}`;
  let sigBytes: Uint8Array<ArrayBuffer>;
  try {
    const raw = decodeBase64Url(parts[3]);
    sigBytes = new Uint8Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer);
  } catch {
    return false;
  }
  const key = await hmacKey(secret);
  return await crypto.subtle.verify('HMAC', key, sigBytes, enc.encode(payload));
}
