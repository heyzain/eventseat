import type { IncomingMessage } from 'node:http';
import type { Principal } from '../../../../packages/core/src/access/policy.ts';
import { requirePrincipal } from '../../../../packages/core/src/access/policy.ts';
import { AccessError } from '../../../../packages/core/src/identity/credentials.ts';
import { discoveryFilters } from '../../../../packages/contracts/src/discovery.ts';
import type { discoveryStore } from '../../../../packages/db/src/discovery-store.ts';
import type { eventPublishingStore } from '../../../../packages/db/src/event-publishing-store.ts';
import type { venueStore } from '../../../../packages/db/src/venue-store.ts';

export interface Publishing {
  venues: ReturnType<typeof venueStore>;
  events: ReturnType<typeof eventPublishingStore>;
  discovery: ReturnType<typeof discoveryStore>;
}

type ParseBody = (request: IncomingMessage, max?: number) => Promise<Record<string, unknown>>;

export async function publishingRoute(
  request: IncomingMessage, path: string, services: Publishing,
  principal: () => Promise<Principal | null>, body: ParseBody, identifier: (value: unknown) => string,
): Promise<{ status: number; data: object } | null> {
  const method = request.method;
  const discovery = /^\/api\/discover(?:\/([^/]+))?$/.exec(path);
  if (discovery && method === 'GET') {
    if (!discovery[1]) {
      const filters = discoveryFilters(new URLSearchParams(request.url?.split('?')[1]));
      return { status: 200, data: await services.discovery.list(filters) };
    }
    const event = await services.discovery.details(identifier(discovery[1]));
    if (!event) throw new AccessError(404, 'not_found');
    return { status: 200, data: event };
  }

  const organizer = /^\/api\/organizations\/([^/]+)\/publishing\/(venues|events)(?:\/([^/]+)(?:\/(layout|versions|publish|status|promo))?)?$/.exec(path);
  if (!organizer) return null;
  const actor = requirePrincipal(await principal());
  const org = identifier(organizer[1]);
  const resource = organizer[3] ? identifier(organizer[3]) : null;
  const action = organizer[4];
  if (organizer[2] === 'venues') {
    if (!resource && method === 'GET') return { status: 200, data: { items: await services.venues.list(actor, org) } };
    if (resource && !action && method === 'GET') return { status: 200, data: await services.venues.details(actor, org, resource) };
    if (!resource && method === 'POST') return { status: 201, data: await services.venues.create(actor, org, await body(request)) };
    if (resource && action === 'layout' && method === 'PATCH') {
      return { status: 200, data: await services.venues.saveDraftLayout(actor, org, resource, await body(request, 2_000_000)) };
    }
    if (resource && action === 'versions' && method === 'POST') {
      return { status: 201, data: await services.venues.publishLayoutVersion(actor, org, resource, await body(request, 2_000_000)) };
    }
  } else {
    if ((!resource && method === 'POST') || (resource && !action && method === 'PATCH')) {
      return { status: resource ? 200 : 201, data: await services.events.save(actor, org, resource, await body(request, 64_000)) };
    }
    if (resource && !action && method === 'GET') return { status: 200, data: await services.events.details(actor, org, resource) };
    if (resource && action === 'publish' && method === 'POST') return { status: 200, data: await services.events.publish(actor, org, resource, await body(request, 64_000)) };
    if (resource && action === 'promo' && method === 'POST') {
      return { status: 200, data: await services.events.savePromo(actor, org, resource, await body(request)) };
    }
    if (resource && action === 'status' && method === 'PATCH') {
      return { status: 200, data: await services.events.transition(actor, org, resource, (await body(request)).action) };
    }
  }
  throw new AccessError(404, 'not_found');
}
