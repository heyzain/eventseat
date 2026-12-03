import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hashPassword, verifyPassword, newToken, tokenHash } from '../../packages/core/src/identity/credentials.ts';
import { assertOrigin, sessionCookie, readSessionCookie } from '../../apps/api/src/routes/auth-http.ts';

test('password hashes are salted and invalid hashes fail closed', async () => {
  const password = 'a very strong passphrase';
  const first = await hashPassword(password);
  const second = await hashPassword(password);
  assert.notEqual(first, second);
  assert.equal(await verifyPassword(password, first), true);
  assert.equal(await verifyPassword('wrong passphrase', first), false);
  assert.equal(await verifyPassword(password, 'invalid'), false);
});

test('opaque tokens and production cookies reject ambiguity and CSRF', () => {
  const token = newToken();
  assert.notEqual(tokenHash(token), token);
  assert.equal(token.length, 43);
  const cookie = sessionCookie(token, true);
  assert.match(cookie, /^__Host-eventseat_session=/);
  assert.match(cookie, /; Secure/);
  assert.match(cookie, /; HttpOnly/);
  assert.equal(readSessionCookie(cookie, true), token);
  assert.equal(readSessionCookie(cookie + '; ' + cookie, true), null);
  assert.throws(() => assertOrigin('https://untrusted.example', 'https://events.example'), { status: 403 });
  assert.throws(() => assertOrigin(undefined, 'https://events.example'), { status: 403 });
});
