import Link from 'next/link';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import type { PublicEvent } from '../../../../../../packages/contracts/src/discovery';
import type { InventorySnapshot } from '../../../../../../packages/contracts/src/inventory';
import { serverApi } from '../../../../lib/api';
import { EventHeader, publicEventDate, SaleLabel } from '../../../discover-ui';
import { TicketPicker } from './picker';

export default async function Tickets({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) notFound();
  const jar = await cookies();
  const [details, map] = await Promise.all([
    serverApi('/api/discover/' + id).catch(() => null),
    serverApi(`/api/events/${id}/inventory`).catch(() => null),
  ]);
  if (details?.status === 404 || map?.status === 404) notFound();
  const event: PublicEvent | null = details?.ok ? await details.json() : null;
  const snapshot: InventorySnapshot | null = map?.ok ? await map.json() : null;
  return <>
    <a href="#seat-selection" className="skip-link">Skip to seat selection</a>
    <EventHeader />
    <main className="discover-shell ticket-workspace" id="seat-selection" tabIndex={-1}>
      {event && snapshot ? <>
        <article className="ticket-event">
          <div className="ticket-event-art" />
          <SaleLabel status={event.status} />
          <h1>{event.title}</h1>
          <p>{event.venue}, {event.city}</p>
          <time dateTime={event.startsAt}>{publicEventDate(event)}</time>
          <p>{event.description}</p>
          <Link href={`/events/${id}`}>View event details</Link>
        </article>
        <TicketPicker event={id} initial={snapshot}
          signedIn={jar.has('__Host-eventseat_session') || jar.has('eventseat_session')} />
      </> : <p role="alert">Seat availability is temporarily unavailable. Reload to try again.</p>}
    </main>
  </>;
}
