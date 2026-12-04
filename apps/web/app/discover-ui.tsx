import Link from 'next/link';
import Form from 'next/form';
import type { Filters, PublicEvent } from '../../../packages/contracts/src/discovery';

const statuses: Record<string, string> = {
  COMING_SOON: 'Coming Soon', ON_SALE: 'On Sale', SOLD_OUT: 'Sold Out', CANCELED: 'Canceled',
  SALES_PAUSED: 'Sales Paused', SALES_CLOSED: 'Sales Closed', COMPLETED: 'Completed', POSTPONED: 'Postponed',
};

export function publicEventDate(event: PublicEvent) {
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: event.timezone }).format(new Date(event.startsAt));
}

export function price(event: PublicEvent, amount: number) {
  const format = new Intl.NumberFormat('en', { style: 'currency', currency: event.currency });
  return format.format(amount / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2));
}

export function EventHeader() {
  return (
    <header className="discovery-header">
      <Link href="/" className="text-xl font-bold tracking-tight">EventSeat</Link>
      <nav aria-label="Main navigation" className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <Link href="/">Discover</Link>
        <Link href="/organizer">For Organizers</Link>
        <Link href="/my-tickets">My tickets</Link>
        <Link href="/account">Account</Link>
      </nav>
    </header>
  );
}

export function filterUrl(filters: Filters, patch: Partial<Filters>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...filters, ...patch })) {
    if (value && !(key === 'page' && value === 1)) params.set(key, String(value));
  }
  return params.size ? '/?' + params : '/';
}

export function SearchForm({ filters }: { filters: Filters }) {
  return (
    <Form action="/" className="discovery-search" key={filterUrl(filters, { page: 1 })}>
      <label>Search events<input name="q" type="search" placeholder="Event or venue" maxLength={100} defaultValue={filters.q} /></label>
      <label>City<input name="city" placeholder="Any city" maxLength={80} defaultValue={filters.city} /></label>
      <label>Date<input name="date" type="date" defaultValue={filters.date} /></label>
      {filters.category && <input type="hidden" name="category" value={filters.category} />}
      <button className="event-button" type="submit">Search events</button>
    </Form>
  );
}

export function EventCard({ event }: { event: PublicEvent }) {
  return (
    <article className="event-card">
      <p className={event.status === 'ON_SALE' ? 'sale-label sale-live' : 'sale-label'}>{statuses[event.status] ?? event.status}</p>
      <div className="mt-auto">
        <p className="event-muted mb-2 text-sm">{event.category}</p>
        <h3 className="text-xl font-bold"><Link href={'/events/' + event.id}>{event.title}</Link></h3>
        <p className="event-muted mt-2">{event.venue}, {event.city}</p>
        <time className="event-muted text-sm" dateTime={event.startsAt}>{publicEventDate(event)}</time>
        <p className="mt-4 font-semibold text-accent">From {price(event, event.priceMinor)}</p>
      </div>
    </article>
  );
}

export function SaleLabel({ status }: { status: string }) {
  return <span className="sale-label">{statuses[status] ?? status}</span>;
}
