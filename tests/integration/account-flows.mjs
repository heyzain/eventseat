import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { Pool } from 'pg';
import { apiRoutes } from '../../apps/api/src/routes/router.ts';
import { mailToken, newToken, tokenHash } from '../../packages/core/src/identity/credentials.ts';
import { identityService } from '../../packages/core/src/identity/service.ts';
import { accessStore } from '../../packages/db/src/access-store.ts';
import { identityStore } from '../../packages/db/src/identity-store.ts';
import { limitAccountRequest } from '../../packages/db/src/account-rate-limit.ts';
import { captureAccountMail } from '../../packages/db/src/account-mail.ts';

export async function accountFlows(t, { schema, owner, apiUrl, workerUrl, event, venueA, orgA, orgB, user }) {
  assert.ok(process.env.REDIS_URL);
  const poolOptions = { options: '-c search_path=' + schema, connectionTimeoutMillis: 3000 };
  const pool = new Pool({ ...poolOptions, connectionString: apiUrl.href });
  const workerPool = new Pool({ ...poolOptions, connectionString: workerUrl.href });
  const key = 'test-key-for-disposable-account-mail';
  const origin = 'https://eventseat.example';
  const server = createServer(apiRoutes(identityService(identityStore(pool), key), accessStore(pool),
    (operation, address, email) => limitAccountRequest(process.env.REDIS_URL, operation, schema + address, email),
    origin));
  server.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await Promise.all([pool.end(), workerPool.end()]);
  });
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  async function request(path, method = 'GET', data, cookie, source = origin) {
    const headers = { Origin: source, 'Content-Type': 'application/json' };
    if (cookie) headers.Cookie = cookie;
    const response = await fetch(base + '/api/' + path, { method, headers, body: data === undefined ? undefined : JSON.stringify(data) });
    return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  async function captured(purpose) {
    let message;
    assert.equal(await captureAccountMail(workerPool, async (row) => { message = row; }), true);
    assert.equal(message.purpose, purpose);
    return mailToken(message.id, key);
  }

  const email = schema + '@example.test';
  const password = 'correct horse battery staple';
  const credentials = { email, password };
  const auth = (action, data, cookie, source) => request('auth/' + action, 'POST', data, cookie, source);
  assert.equal((await request('organizations')).status, 401);
  assert.equal((await auth('sign-up', credentials, undefined, 'https://foreign.example')).status, 403);
  assert.deepEqual((await auth('sign-up', credentials)).data, { ok: true });
  assert.deepEqual((await auth('sign-up', credentials)).data, { ok: true });
  assert.equal((await auth('sign-in', credentials)).status, 403);
  const firstVerification = await captured('verify');
  assert.equal((await auth('resend-verification', { email })).status, 202);
  assert.equal((await auth('verify-email', { token: firstVerification })).status, 400);
  const verify = await captured('verify');
  assert.equal((await auth('verify-email', { token: verify })).status, 200);
  assert.equal((await auth('verify-email', { token: verify })).status, 400);
  assert.equal((await auth('sign-in', { email, password: 'wrong' })).status, 401);
  const first = (await auth('sign-in', credentials)).cookie;
  assert.ok(first);
  const cookie = (await auth('sign-in', credentials, first)).cookie;
  assert.ok(cookie);
  assert.notEqual(cookie, first);
  assert.equal((await request('auth/session', 'GET', undefined, first)).status, 401);
  const session = await request('auth/session', 'GET', undefined, cookie);
  assert.equal(session.status, 200);
  const actor = session.data.id;
  assert.equal((await request('auth/profile', 'PATCH', { displayName: 'Guest' })).status, 401);
  assert.equal((await request('auth/profile', 'PATCH', { displayName: ' Example Name ' }, cookie)).status, 200);
  assert.equal((await request('auth/session', 'GET', undefined, cookie)).data.displayName, 'Example Name');
  await owner.query("UPDATE organizations SET verified_status='APPROVED' WHERE id=$1", [orgA]);
  await owner.query("INSERT INTO organization_members(organization_id,user_id,member_role) VALUES ($1,$2,'MEMBER')", [orgA, actor]);
  assert.deepEqual((await request('organizations', 'GET', undefined, cookie)).data.items.map((item) => item.id), [orgA]);
  assert.equal((await request('organizations/' + orgA, 'GET', undefined, cookie)).status, 200);
  assert.equal((await request('organizations/' + orgB, 'GET', undefined, cookie)).status, 404);
  assert.equal((await request('organizations/' + orgB + '/members/' + user, 'PATCH', { role: 'ADMIN' }, cookie)).status, 404);
  assert.equal((await request('organizations/' + orgA + '/members/' + user, 'PATCH', { role: 'ADMIN' }, cookie)).status, 403);
  assert.equal((await request('organizations/' + orgB + '/events/' + event, 'GET', undefined, cookie)).status, 404);
  assert.equal((await request('organizations/' + orgB + '/audit', 'GET', undefined, cookie)).status, 404);
  assert.equal((await request('events/' + event + '/gate-access', 'GET', undefined, cookie)).status, 404);
  await owner.query('INSERT INTO event_staff_assignments(event_id,user_id) VALUES ($1,$2)', [event, actor]);
  assert.equal((await request('events/' + event + '/gate-access', 'GET', undefined, cookie)).status, 200);
  const other = (await owner.query(`INSERT INTO events (organization_id,venue_id,title,category,description,timezone,currency,sale_starts_at,sale_ends_at,event_starts_at,event_ends_at)
    SELECT organization_id,$2,'Other',category,description,timezone,currency,sale_starts_at,sale_ends_at,event_starts_at,event_ends_at FROM events WHERE id=$1 RETURNING id`, [event, venueA])).rows[0].id;
  assert.equal((await request('events/' + other + '/gate-access', 'GET', undefined, cookie)).status, 404);
  await owner.query("UPDATE event_staff_assignments SET status='REVOKED' WHERE event_id=$1 AND user_id=$2", [event, actor]);
  assert.equal((await request('events/' + event + '/gate-access', 'GET', undefined, cookie)).status, 404);
  await owner.query("UPDATE organization_members SET member_role='OWNER' WHERE organization_id=$1 AND user_id=$2", [orgA, actor]);
  assert.equal((await request('organizations/' + orgA + '/members/' + user, 'PATCH', { role: 'ADMIN' }, cookie)).status, 200);
  assert.ok((await request('organizations/' + orgA + '/audit', 'GET', undefined, cookie)).data.items.some((item) => item.action === 'membership.changed'));
  assert.equal((await request('organizations/' + orgA + '/members/' + actor, 'PATCH', { role: 'REVOKED' }, cookie)).status, 409);
  const targetEmail = (await owner.query('SELECT email FROM users WHERE id=$1', [user])).rows[0].email;
  await owner.query(`UPDATE users SET email_verified_at=now(),
    password_hash=(SELECT password_hash FROM users WHERE id=$2) WHERE id=$1`, [user, actor]);
  await owner.query("UPDATE organization_members SET member_role='OWNER' WHERE organization_id=$1 AND user_id=$2", [orgA, user]);
  const secondOwner = (await auth('sign-in', { email: targetEmail, password })).cookie;
  assert.ok(secondOwner);
  const concurrent = await Promise.all([
    request('organizations/' + orgA + '/members/' + actor, 'PATCH', { role: 'ADMIN' }, cookie),
    request('organizations/' + orgA + '/members/' + user, 'PATCH', { role: 'ADMIN' }, secondOwner),
  ]);
  assert.deepEqual(concurrent.map((result) => result.status).sort(), [200, 409]);
  await owner.query("UPDATE organization_members SET member_role='OWNER' WHERE organization_id=$1 AND user_id=$2", [orgA, actor]);
  const invitesPath = 'organizations/' + orgA + '/invites';
  assert.equal((await request(invitesPath, 'POST', { email: targetEmail, role: 'MEMBER' }, cookie)).status, 409);
  const staleToken = newToken();
  await owner.query(`INSERT INTO organization_invites (id,organization_id,invited_by,email,role,token_hash,expires_at)
    VALUES (gen_random_uuid(),$1,$2,$3,'MEMBER',$4,now()+interval '1 hour')`, [orgA, actor, targetEmail, tokenHash(staleToken)]);
  assert.equal((await request('organizations/' + orgA + '/members/' + user, 'PATCH', { role: 'REVOKED' }, cookie)).status, 200);
  const previousInvite = await owner.query('SELECT revoked_at FROM organization_invites WHERE token_hash=$1', [tokenHash(staleToken)]);
  assert.ok(previousInvite.rows[0].revoked_at);
  const freshInvite = await request(invitesPath, 'POST', { email: targetEmail, role: 'MEMBER' }, cookie);
  assert.equal(freshInvite.status, 201);
  assert.equal((await request('organization-invites/accept', 'POST', { token: staleToken }, secondOwner)).status, 404);
  assert.equal((await request('organization-invites/accept', 'POST', { token: freshInvite.data.token }, secondOwner)).status, 200);
  assert.equal((await request('organization-invites/accept', 'POST', { token: freshInvite.data.token }, secondOwner)).status, 404);
  assert.equal((await request('organizations/' + orgA, 'GET', undefined, secondOwner)).data.member_role, 'MEMBER');
  await owner.query("UPDATE organization_members SET status='REVOKED' WHERE organization_id=$1 AND user_id=$2", [orgA, actor]);
  assert.equal((await request('organizations/' + orgA, 'GET', undefined, cookie)).status, 404);

  assert.deepEqual((await auth('request-reset', { email: 'unknown-' + email })).data, { ok: true });
  assert.deepEqual((await auth('request-reset', { email })).data, { ok: true });
  const expiredReset = await captured('reset');
  await owner.query("UPDATE account_tokens SET expires_at=now()-interval '1 second' WHERE token_hash=$1", [tokenHash(expiredReset)]);
  const replacement = 'a different strong passphrase';
  assert.equal((await auth('reset-password', { token: expiredReset, password: replacement })).status, 400);
  await auth('request-reset', { email });
  const reset = await captured('reset');
  assert.equal((await auth('reset-password', { token: reset, password: replacement })).status, 200);
  assert.equal((await auth('reset-password', { token: reset, password: replacement })).status, 400);
  assert.equal((await request('auth/session', 'GET', undefined, cookie)).status, 401);
  assert.equal((await auth('sign-in', credentials)).status, 401);
  const replacementCookie = (await auth('sign-in', { email, password: replacement })).cookie;
  assert.ok(replacementCookie);
  await owner.query("UPDATE account_sessions SET expires_at=now()-interval '1 second' WHERE user_id=$1", [actor]);
  assert.equal((await request('auth/session', 'GET', undefined, replacementCookie)).status, 401);
  const logoutCookie = (await auth('sign-in', { email, password: replacement })).cookie;
  assert.ok(logoutCookie);
  assert.equal((await auth('logout', undefined, logoutCookie)).status, 200);
  assert.equal((await request('auth/session', 'GET', undefined, logoutCookie)).status, 401);
  for (let n = 0; n < 8; n += 1) assert.equal((await auth('request-reset', { email: 'limited-' + email })).status, 202);
  assert.equal((await auth('request-reset', { email: 'limited-' + email })).status, 429);
}
