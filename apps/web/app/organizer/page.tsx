import { cookies } from 'next/headers';
import Link from 'next/link';
import { EventHeader } from '../discover-ui';
import { serverApi } from '../../lib/api';
import { PublishingWorkspace } from './workspace';

interface Organization { id: string; name: string; verified_status: string; member_role: string }

export default async function Organizer({ searchParams }: { searchParams: Promise<{ org?: string }> }) {
  const [query, jar] = await Promise.all([searchParams, cookies()]);
  const session = jar.get('__Host-eventseat_session') ?? jar.get('eventseat_session');
  const cookie = session ? session.name + '=' + session.value : undefined;
  const response = session ? await serverApi('/api/organizations', cookie).catch(() => null) : null;
  const organizations: Organization[] | undefined = response?.ok ? (await response.json()).items : undefined;
  const org = organizations?.find((item) => item.id === query.org) ?? organizations?.[0];
  const data = org ? await Promise.all([
    serverApi('/api/organizations/' + org.id + '/publishing/venues', cookie),
    serverApi('/api/organizations/' + org.id + '/events', cookie),
  ]).then(async ([venues, events]) => venues.ok && events.ok
    ? { venues: (await venues.json()).items, events: (await events.json()).items } : null).catch(() => null) : null;

  return (
    <>
      <a className="skip-link" href="#organizer-content">Skip to organizer workspace</a>
      <EventHeader />
      <main className="discover-shell event-results" id="organizer-content" tabIndex={-1}>
        <h1 className="text-3xl font-bold">Organizer workspace</h1>
        {!session || response?.status === 401 ? <Link href="/sign-in">Sign in to manage events</Link>
          : !organizations || (org && !data) ? <p role="alert">Organizer data could not be loaded. Try refreshing the page.</p>
            : <>
              {organizations.length > 1 && <nav aria-label="Organizations" className="discovery-categories">
                {organizations.map((item) => <Link key={item.id} href={'/organizer?org=' + item.id}
                  aria-current={item.id === org?.id ? 'true' : undefined}>{item.name}</Link>)}
              </nav>}
              <PublishingWorkspace key={org?.id ?? 'new'} org={org} venues={data?.venues ?? []} events={data?.events ?? []} />
            </>}
      </main>
    </>
  );
}
