import type { IncomingMessage, ServerResponse } from 'node:http';
import { AccessError } from '../../../../packages/core/src/identity/credentials.ts';
import type { identityService } from '../../../../packages/core/src/identity/service.ts';
import { requirePrincipal } from '../../../../packages/core/src/access/policy.ts';
import type { accessStore } from '../../../../packages/db/src/access-store.ts';
import { publishingRoute } from './publishing.ts';
import type { Publishing } from './publishing.ts';
import { assertOrigin, readSessionCookie, sessionCookie, sessionSeconds } from './auth-http.ts';
import type { reservationStore } from '../../../../packages/db/src/reservation-store.ts';
import { reservationKey } from '../../../../packages/core/src/inventory/selection.ts';
import type { inventoryStream } from './inventory-stream.ts';
import { checkoutRoute } from './checkout.ts';
import type { checkoutStore } from '../../../../packages/db/src/checkout-store.ts';
import type { PaymentObservation } from '../../../../packages/core/src/commerce/stripe.ts';
import { verifyStripeEvent } from '../../../../packages/core/src/commerce/stripe.ts';
import type { walletStore } from '../../../../packages/db/src/wallet-store.ts';
import { ticketsRoute } from './tickets.ts';

type Identity = ReturnType<typeof identityService>;
type Access = ReturnType<typeof accessStore>;
type Limit = (operation: string, address: string, email?: string) => Promise<void>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function reply(response: ServerResponse, status: number, data: object) {
  response.writeHead(status).end(JSON.stringify(data));
}

async function rawBody(request: IncomingMessage, max: number): Promise<Buffer> {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') throw new AccessError(415, 'invalid_content_type');
  const bytes: Buffer[] = [];
  let length = 0;
  for await (const block of request.iterator({ destroyOnReturn: false })) {
    length += block.length;
    if (length > max) {
      request.resume();
      throw new AccessError(413, 'body_too_large');
    }
    bytes.push(block);
  }
  return Buffer.concat(bytes);
}

async function body(request: IncomingMessage, max = 4096): Promise<Record<string, unknown>> {
  const raw = await rawBody(request, max);
  try {
    const value: unknown = JSON.parse(raw.toString());
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch {
    throw new AccessError(400, 'invalid_json');
  }
}

function email(value: unknown) {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (normalized.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) throw new AccessError(400, 'invalid_email');
  return normalized;
}

function password(value: unknown, minimum: number) {
  if (typeof value !== 'string' || value.length < minimum || Buffer.byteLength(value) > 256) throw new AccessError(400, 'invalid_password');
  return value;
}

function credential(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) throw new AccessError(400, 'invalid_token');
  return value;
}

function identifier(value: unknown) {
  if (typeof value !== 'string' || !uuid.test(value)) throw new AccessError(404, 'not_found');
  return value.toLowerCase();
}

export function apiRoutes(identity: Identity, access: Access, limit: Limit, origin: string, publishing?: Publishing,
  reservations?: ReturnType<typeof reservationStore>, inventory?: ReturnType<typeof inventoryStream>,
  checkout?: ReturnType<typeof checkoutStore>,
  stripe?: { secret: string; enqueue(id: string, observation: PaymentObservation): Promise<void> },
  wallet?: ReturnType<typeof walletStore>) {
  const secure = origin.startsWith('https:');
  return async (request: IncomingMessage, response: ServerResponse) => {
    const path = request.url?.split('?')[0] ?? '';
    const method = request.method;
    const token = readSessionCookie(request.headers.cookie, secure);
    const buyer = async () => {
      const actor = requirePrincipal(await identity.resolveSession(token));
      if (!actor.verified) throw new AccessError(403, 'verified_account_required');
      return actor.id;
    };
    try {
      if (method === 'POST' && path === '/api/webhooks/stripe' && stripe) {
        const raw = await rawBody(request, 256 * 1024);
        const event = verifyStripeEvent(raw, request.headers['stripe-signature'], stripe.secret);
        if (event.observation) await stripe.enqueue(event.id, event.observation);
        return reply(response, 200, { received: true });
      }
      if (method === 'POST' || method === 'PATCH') assertOrigin(request.headers.origin, origin);
      if (path.startsWith('/api/auth/')) {
        if (method === 'GET' && path === '/api/auth/session') {
          return reply(response, 200, requirePrincipal(await identity.resolveSession(token)));
        }
        if (method === 'PATCH' && path === '/api/auth/profile') {
          requirePrincipal(await identity.resolveSession(token));
          const { displayName } = await body(request);
          if (typeof displayName !== 'string' || !displayName.trim() || displayName.trim().length > 80) {
            throw new AccessError(400, 'invalid_display_name');
          }
          if (!token || !await identity.updateProfile(token, displayName.trim())) throw new AccessError(401, 'authentication_required');
          return reply(response, 200, { ok: true });
        }
        if (method !== 'POST') throw new AccessError(404, 'not_found');
        const operation = path.slice('/api/auth/'.length);
        if (operation === 'logout') {
          await identity.logout(token);
          response.setHeader('Set-Cookie', sessionCookie(null, secure));
          return reply(response, 200, { ok: true });
        }
        const address = request.socket.remoteAddress ?? 'unknown';
        const input = await body(request);
        switch (operation) {
          case 'sign-up':
          case 'sign-in':
          case 'resend-verification':
          case 'request-reset': {
            const addressEmail = email(input.email);
            await limit(operation, address, addressEmail);
            if (operation === 'sign-up') await identity.signUp(addressEmail, password(input.password, 15));
            if (operation === 'resend-verification') await identity.resendVerification(addressEmail);
            if (operation === 'request-reset') await identity.requestReset(addressEmail);
            if (operation === 'sign-in') {
              const issued = await identity.signIn(addressEmail, password(input.password, 1), token, sessionSeconds);
              response.setHeader('Set-Cookie', sessionCookie(issued, secure));
            }
            return reply(response, operation === 'sign-in' ? 200 : 202, { ok: true });
          }
          case 'verify-email':
          case 'reset-password':
            await limit(operation, address);
            await identity.confirm(credential(input.token), operation === 'verify-email' ? 'verify' : 'reset',
              operation === 'reset-password' ? password(input.password, 15) : undefined);
            if (operation === 'reset-password') response.setHeader('Set-Cookie', sessionCookie(null, secure));
            return reply(response, 200, { ok: true });
          default:
            throw new AccessError(404, 'not_found');
        }
      }

      if (publishing && (path.startsWith('/api/discover') || path.includes('/publishing/'))) {
        const result = await publishingRoute(request, path, publishing, () => identity.resolveSession(token), body, identifier);
        if (result) return reply(response, result.status, result.data);
      }
      const hold = /^\/api\/events\/([^/]+)\/reservations(?:\/([^/]+)(\/release)?)?$/.exec(path);
      if (checkout && (path.endsWith('/checkout') || path.endsWith('/checkout/quote'))) {
        const result = await checkoutRoute(request, path, checkout, buyer, body, identifier, Boolean(stripe));
        if (result) return reply(response, result.status, result.data);
      }
      if (wallet && path.startsWith('/api/my-tickets')) {
        const result = await ticketsRoute(request, path, wallet, buyer, body, identifier);
        if (result) return reply(response, 200, result);
      }
      const map = /^\/api\/events\/([^/]+)\/inventory(\/stream)?$/.exec(path);
      if (method === 'GET' && map && inventory) {
        const event = identifier(map[1]);
        if (map[2]) return await inventory.open(event, request, response);
        return reply(response, 200, await inventory.snapshot(event));
      }
      if (hold && reservations) {
        const actor = requirePrincipal(await identity.resolveSession(token));
        const event = identifier(hold[1]);
        if (!actor.verified) throw new AccessError(403, 'verified_account_required');
        if (method === 'POST' && !hold[2]) {
          const key = reservationKey(request.headers['idempotency-key']);
          const input = await body(request);
          await limit('reserve-inventory', request.socket.remoteAddress ?? 'unknown', actor.id);
          return reply(response, 201, await reservations.reserve(event, actor.id, key, input));
        }
        if (method === 'GET' && hold[2] && !hold[3]) {
          return reply(response, 200, await reservations.get(event, identifier(hold[2]), actor.id));
        }
        if (method === 'POST' && hold[3]) {
          await reservations.releaseReservation(event, identifier(hold[2]), actor.id);
          return reply(response, 200, { ok: true });
        }
      }
      const organizationPath = /^\/api\/organizations(?:\/([^/]+)(?:\/(members|invites|audit|events)(?:\/([^/]+))?)?)?$/.exec(path);
      const eventPath = /^\/api\/events\/([^/]+)\/(gate-access|staff)(?:\/([^/]+))?$/.exec(path);
      if (!organizationPath && !eventPath && path !== '/api/organization-invites/accept') return reply(response, 404, { error: 'not_found' });
      const actor = requirePrincipal(await identity.resolveSession(token));
      if (path === '/api/organization-invites/accept' && method === 'POST') {
        await access.acceptInvite(actor, credential((await body(request)).token));
        return reply(response, 200, { ok: true });
      }
      if (organizationPath) {
        const [, organizationId, resource, target] = organizationPath;
        if (!organizationId && method === 'GET') return reply(response, 200, { items: await access.list(actor) });
        if (!organizationId && method === 'POST') {
          const { name } = await body(request);
          if (typeof name !== 'string' || !name.trim() || name.length > 120) throw new AccessError(400, 'invalid_name');
          return reply(response, 201, await access.create(actor, name.trim()));
        }
        const id = identifier(organizationId);
        if (!resource && method === 'GET') return reply(response, 200, await access.read(actor, id));
        if (resource === 'events' && !target && method === 'GET') return reply(response, 200, { items: await access.events(actor, id) });
        if (resource === 'events' && target && method === 'GET') return reply(response, 200, await access.event(actor, id, identifier(target)));
        if (resource === 'audit' && !target && method === 'GET') return reply(response, 200, { items: await access.audit(actor, id) });
        if (resource === 'members' && !target && method === 'GET') return reply(response, 200, { items: await access.members(actor, id) });
        if (resource === 'members' && target && method === 'PATCH') {
          const { role } = await body(request);
          if (role !== 'OWNER' && role !== 'ADMIN' && role !== 'MEMBER' && role !== 'REVOKED') throw new AccessError(400, 'invalid_role');
          await access.changeMember(actor, id, identifier(target), role);
          return reply(response, 200, { ok: true });
        }
        if (resource === 'invites' && !target && method === 'POST') {
          const input = await body(request);
          if (input.role !== 'ADMIN' && input.role !== 'MEMBER') throw new AccessError(400, 'invalid_role');
          const invite = await access.invite(actor, id, email(input.email), input.role);
          return reply(response, 201, invite);
        }
      }
      if (eventPath) {
        const event = identifier(eventPath[1]);
        if (eventPath[2] === 'gate-access' && !eventPath[3] && method === 'GET') {
          await access.gate(actor, event);
          return reply(response, 200, { eventId: event });
        }
        if (eventPath[2] === 'staff' && eventPath[3] && method === 'PATCH') {
          const { status } = await body(request);
          if (status !== 'ACTIVE' && status !== 'REVOKED') throw new AccessError(400, 'invalid_status');
          await access.assignStaff(actor, event, identifier(eventPath[3]), status);
          return reply(response, 200, { ok: true });
        }
      }
      return reply(response, 404, { error: 'not_found' });
    } catch (error) {
      if (response.headersSent) { response.end(); return; }
      if (error instanceof AccessError) {
        if (error.status === 429) response.setHeader('Retry-After', error.code === 'reservation_rate_limited' ? '60' : '900');
        return reply(response, error.status, { error: error.code });
      }
      process.stderr.write('EventSeat API request failed.\n');
      return reply(response, 500, { error: 'internal_error' });
    }
  };
}
