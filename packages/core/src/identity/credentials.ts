import { createHash, createHmac, randomBytes, scrypt as derive, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const parameters = { N: 2 ** 17, r: 8, p: 1, maxmem: 160 * 1024 * 1024 };
let pending = 0;
const derivePassword = promisify((password: string, salt: Buffer, callback: (error: Error | null, key: Buffer) => void) =>
  derive(password, salt, 32, parameters, callback));

async function passwordKey(password: string, salt: Buffer) {
  if (pending >= 2) throw new AccessError(503, 'try_again');
  pending += 1;
  try {
    return await derivePassword(password, salt);
  } finally {
    pending -= 1;
  }
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const hash = await passwordKey(password, salt);
  return 'scrypt-v1:' + salt.toString('hex') + ':' + hash.toString('hex');
}

export async function verifyPassword(password: string, stored: string) {
  const match = /^scrypt-v1:([a-f0-9]{32}):([a-f0-9]{64})$/.exec(stored);
  if (!match?.[1] || !match[2]) return false;
  const hash = await passwordKey(password, Buffer.from(match[1], 'hex'));
  return timingSafeEqual(hash, Buffer.from(match[2], 'hex'));
}

export const dummyPasswordHash = 'scrypt-v1:' + '0'.repeat(32) + ':' + '0'.repeat(64);
export const newToken = () => randomBytes(32).toString('base64url');
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export const mailToken = (id: string, key: string) =>
  createHmac('sha256', key).update('eventseat:account-mail:' + id).digest('base64url');

export class AccessError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
