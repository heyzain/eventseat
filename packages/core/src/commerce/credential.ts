import { createHash, createHmac } from 'node:crypto';

export function ticketSigningKey(configured: string | undefined, fallback: string) {
  const key = configured ?? fallback;
  if (Buffer.byteLength(key) < 32) throw new Error('TICKET_CREDENTIAL_KEY requires at least 32 bytes');
  return key;
}

export function ticketCredential(key: string, ticketId: string, nonce: string) {
  const token = createHmac('sha256', key).update(`eventseat:ticket:v1:${ticketId}:${nonce}`).digest('base64url');
  return { token, hash: createHash('sha256').update(token).digest('hex') };
}
