import { createHmac, timingSafeEqual } from 'node:crypto';

// Resend signs every webhook with the Svix scheme (https://resend.com/docs/webhooks/verify-webhooks-requests):
//   headers  svix-id, svix-timestamp (unix seconds), svix-signature ("v1,<base64> v1,<base64> ..." - several while a secret is rotated)
//   signed   `${svix-id}.${svix-timestamp}.${raw request body}` with HMAC-SHA256, the key being the base64 part of the secret ("whsec_<base64>")
// Implemented here (about 25 lines of node:crypto) instead of adding a dependency. What it guarantees:
//   * the RAW bytes are verified, never a re-serialised JSON object;
//   * a timestamp outside the tolerance (default 5 minutes, either direction) is refused, so a captured request cannot be replayed later;
//   * the comparison is constant-time and length-safe; every malformed input is a plain `false`, never an exception;
//   * only "v1" signatures count (an unknown scheme is ignored).
export type SvixHeaders = { id: string | undefined; timestamp: string | undefined; signature: string | undefined };
export type VerifyResult = { ok: true } | { ok: false; reason: 'missing_headers' | 'bad_timestamp' | 'stale_timestamp' | 'bad_secret' | 'no_match' };

export function verifySvix(rawBody: Buffer, headers: SvixHeaders, secret: string, nowMs: number, toleranceSeconds = 300): VerifyResult {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature || id.length > 256 || signature.length > 2000) return { ok: false, reason: 'missing_headers' };
  if (!/^\d{1,12}$/.test(timestamp)) return { ok: false, reason: 'bad_timestamp' };
  if (Math.abs(Math.floor(nowMs / 1000) - Number(timestamp)) > toleranceSeconds) return { ok: false, reason: 'stale_timestamp' };
  const b64 = secret.startsWith('whsec_') ? secret.slice(6) : secret;
  const key = Buffer.from(b64, 'base64');
  if (key.length < 8) return { ok: false, reason: 'bad_secret' };
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.`).update(rawBody).digest();
  for (const part of signature.split(' ')) {
    const [version, value] = part.split(',', 2);
    if (version !== 'v1' || !value) continue;
    const given = Buffer.from(value, 'base64');
    if (given.length === expected.length && timingSafeEqual(given, expected)) return { ok: true };
  }
  return { ok: false, reason: 'no_match' };
}

// Used by tests and tools to produce a valid signature for a body (the same scheme the sender uses).
export function signSvix(rawBody: Buffer | string, id: string, timestampSeconds: number, secret: string): string {
  const key = Buffer.from(secret.startsWith('whsec_') ? secret.slice(6) : secret, 'base64');
  return `v1,${createHmac('sha256', key).update(`${id}.${timestampSeconds}.`).update(rawBody).digest('base64')}`;
}
