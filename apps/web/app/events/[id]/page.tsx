import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { PublicEvent } from '../../../../../packages/contracts/src/discovery';
import { serverApi } from '../../../lib/api';
import { EventHeader, price, publicEventDate, SaleLabel } from '../../discover-ui';

export default async function EventPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) notFound();
  const response = await serverApi('/api/discover/' + id).catch(() => null);
  if (response?.status === 404) notFound();
  const event: PublicEvent | null = response?.ok ? await response.json() : null;
  return (
    <>
      <a className="skip-link" href="#event-detail">Skip to event details</a>
      <EventHeader />
      <main className="discover-shell event-results" id="event-detail" tabIndex={-1}>
        <Link href="/">Back to Discover</Link>
        {!event ? <p role="alert">Event details are temporarily unavailable.</p> :
          <article className="event-detail">
            <SaleLabel status={event.status} />
            <h1 className="text-3xl font-bold md:text-5xl">{event.title}</h1>
            <p>{event.venue}, {event.city}</p>
            <time dateTime={event.startsAt}>{publicEventDate(event)}</time>
            <p className="whitespace-pre-wrap">{event.description}</p>
            <p className="font-semibold text-accent">{price(event, event.priceMinor)}
              {event.maxPriceMinor > event.priceMinor && ' – ' + price(event, event.maxPriceMinor)}</p>
            <Link className="event-button" href={`/events/${event.id}/tickets`}>Select tickets</Link>
          </article>}
      </main>
    </>
  );
}
