import Link from 'next/link';
import { Suspense } from 'react';
import { categories, discoveryFilters } from '../../../packages/contracts/src/discovery';
import type { PublicEvent } from '../../../packages/contracts/src/discovery';
import { serverApi } from '../lib/api';
import { EventCard, EventHeader, filterUrl, SearchForm } from './discover-ui';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function Home({ searchParams }: { searchParams: SearchParams }) {
  return (
    <>
      <a className="skip-link" href="#events">Skip to events</a>
      <EventHeader />
      <main className="discover-shell">
        <section className="event-hero">
          <h1>Find. Book.<br /><span>Be There.</span></h1>
          <p>Find concerts, matches, theatre and festivals near you.</p>
          <Link href="#events" className="event-button">Explore events</Link>
        </section>
        <section id="events" tabIndex={-1} aria-label="Event results">
          <Suspense fallback={<p className="event-results" role="status">Loading events.</p>}>
            <EventResults searchParams={searchParams} />
          </Suspense>
        </section>
      </main>
    </>
  );
}

async function EventResults({ searchParams }: { searchParams: SearchParams }) {
  const search = await searchParams;
  const filters = discoveryFilters({ get(name) {
    const value = search[name];
    return typeof value === 'string' ? value : null;
  } });
  const url = '/api/discover' + filterUrl(filters, {}).slice(1);
  const listing: { items: PublicEvent[]; hasMore: boolean } | null = await serverApi(url).then((response) =>
    response.ok ? response.json() : null).catch(() => null);
  const filtered = Boolean(filters.q || filters.city || filters.category || filters.date);

  return (
    <>
      <SearchForm filters={filters} />
      <nav className="discovery-categories" aria-label="Event category">
        {['', ...categories].map((category) => (
          <Link key={category} href={filterUrl(filters, { category, page: 1 })}
            aria-current={category === filters.category ? 'true' : undefined}>{category || 'All Events'}</Link>
        ))}
      </nav>
      <section className="event-results" aria-labelledby="event-results-title">
        <h2 id="event-results-title" className="text-2xl font-bold md:text-3xl">{filtered ? 'Matching events' : 'Featured Events'}</h2>
        {!listing ? <p role="alert">Events are temporarily unavailable. <Link href={filterUrl(filters, {})}>Try again</Link>.</p>
          : listing.items.length === 0 ? <p role="status">No events found. {filtered && <Link href="/#events">Clear filters</Link>}</p>
            : <div className="event-grid">{listing.items.map((event) => <EventCard key={event.id} event={event} />)}</div>}
        {listing && (filters.page > 1 || listing.hasMore) && <nav aria-label="Event results pages" className="flex flex-wrap gap-4">
          {filters.page > 1 && <Link className="event-button" href={filterUrl(filters, { page: filters.page - 1 }) + '#events'}>Previous page</Link>}
          {listing.hasMore && filters.page < 1000 && <Link className="event-button" href={filterUrl(filters, { page: filters.page + 1 }) + '#events'}>Next page</Link>}
        </nav>}
      </section>
    </>
  );
}
