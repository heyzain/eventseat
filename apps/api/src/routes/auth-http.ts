import { AccessError } from '../../../../packages/core/src/identity/credentials.ts';

export const sessionSeconds = 60 * 60 * 24 * 7;
const cookieName = (secure: boolean) => secure ? '__Host-eventseat_session' : 'eventseat_session';
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

export function sessionCookie(token: string | null, secure: boolean) {
  return cookieName(secure) + '=' + (token ?? '') +
    '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + (token ? sessionSeconds : 0) + (secure ? '; Secure' : '');
}

export function readSessionCookie(header: string | undefined, secure: boolean) {
  const prefix = cookieName(secure) + '=';
  const matches = header?.split(';').map((part) => part.trim()).filter((part) => part.startsWith(prefix));
  const token = matches?.[0]?.slice(prefix.length);
  return matches?.length === 1 && token && tokenPattern.test(token) ? token : null;
}

export function assertOrigin(origin: string | undefined, expected: string) {
  if (origin !== expected) throw new AccessError(403, 'invalid_origin');
}
