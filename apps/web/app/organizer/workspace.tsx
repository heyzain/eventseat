'use client';

import { useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import type { EventDraft, Layout, Section } from '../../../../packages/contracts/src/publishing';
import { SeatEditor } from './seat-editor';
import { categories } from '../../../../packages/contracts/src/discovery';

interface Organization { id: string; name: string; verified_status: string; member_role: string }
interface Version { id: string; number: number; sections: string[] | null }
interface Venue { id: string; name: string; city: string; timezone: string; versions: Version[] }
interface Event { id: string; title: string; status: string }
type Request = <T>(path: string, method: string, data?: object) => Promise<T>;
interface AsyncState { pending: boolean; message: string; failure: boolean }

const initialState: AsyncState = { pending: false, message: '', failure: false };
const messages: Record<string, string> = {
  organization_approval_required: 'The organization needs approval before it can publish events.',
  invalid_schedule: 'Check the date and time order. Use ISO timestamps with a timezone, such as 2027-02-01T18:00:00+05:00.',
  missing_section_pricing: 'Assign a price tier to every section in the selected layout.',
  duplicate_seat_position: 'Move seats so each seat has its own position within the section.',
  duplicate_section: 'Use a unique name for each section.',
  event_draft_changed: 'Another editor saved a newer draft. Reload the event before publishing.',
  invalid_price: 'Enter ticket prices as whole numbers in the currency’s minor unit.',
  venue_draft_changed: 'The saved draft changed. Reload the venue and review it before publishing.',
  published_event_protected: 'Published pricing, layout and inventory are locked.',
  invalid_event_transition: 'This event cannot take that action in its current state.',
  invalid_timezone: 'Enter an IANA timezone, such as Asia/Karachi.',
  authentication_required: 'Your session expired. Sign in and try again.',
  forbidden: 'Your organization role does not allow this action.',
};

function usePublishingRequest() {
  const lock = useRef(false);
  const [state, setState] = useState(initialState);
  async function run(action: (request: Request) => Promise<void>, message: string) {
    if (lock.current) return;
    lock.current = true;
    setState({ ...initialState, pending: true });
    try {
      await action(async (path, method, data) => {
        const response = await fetch(path, {
          method, headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000),
          ...(data ? { body: JSON.stringify(data) } : {}),
        });
        if (!response.ok) {
          const error = await response.json().catch(() => ({}));
          throw new Error(messages[error.error] ?? 'The request failed. Check the form and try again.');
        }
        return response.json();
      });
      setState({ pending: false, message, failure: false });
    } catch (error) {
      setState({ pending: false, message: error instanceof Error ? error.message : 'The request failed.', failure: true });
    } finally {
      lock.current = false;
    }
  }
  return { state, run };
}

function Feedback({ state }: { state: AsyncState }) {
  return <p role={state.failure ? 'alert' : 'status'}>{state.pending ? 'Working…' : state.message}</p>;
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <section className="organizer-panel"><h2 className="text-xl font-bold">{title}</h2>{children}</section>;
}

function organizerPath(id: string) { return '/api/organizations/' + id + '/publishing'; }
function formValues(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  return new FormData(event.currentTarget);
}
function field(form: FormData, name: string) { return String(form.get(name) ?? ''); }

export function PublishingWorkspace({ org, venues, events }: { org: Organization | undefined; venues: Venue[]; events: Event[] }) {
  const router = useRouter();
  const { state, run } = usePublishingRequest();
  if (!org) return (
    <Panel title="Create an organization">
      <form className="organizer-form" onSubmit={(event) => {
        const form = formValues(event);
        void run(async (request) => {
          const result = await request<{ id: string }>('/api/organizations', 'POST', { name: field(form, 'name') });
          router.push('/organizer?org=' + result.id);
        }, 'Organization created.');
      }}>
        <label>Organization name<input name="name" required maxLength={120} /></label>
        <button type="submit" className="event-button" disabled={state.pending}>Create organization</button>
      </form>
      <Feedback state={state} />
    </Panel>
  );
  const canManage = org.member_role !== 'MEMBER' && org.verified_status !== 'SUSPENDED';
  return (
    <>
      <p>{org.name} <span className="sale-label">{org.verified_status === 'PENDING' ? 'Awaiting approval' : org.verified_status}</span></p>
      {canManage ? <div className="organizer-grid">
        <VenueBuilder org={org.id} venues={venues} />
        <EventEditor org={org.id} approved={org.verified_status === 'APPROVED'} venues={venues} events={events} />
      </div> : <Panel title="Organization events">
        {events.length ? <ul>{events.map((event) => <li key={event.id}>{event.title} · {event.status}</li>)}</ul>
          : <p>No events yet.</p>}
      </Panel>}
    </>
  );
}

function VenueBuilder({ org, venues }: { org: string; venues: Venue[] }) {
  const router = useRouter();
  const { state, run } = usePublishingRequest();
  const [selected, setSelected] = useState('');
  const [layoutMode, setLayoutMode] = useState<'RESERVED' | 'GENERAL_ADMISSION'>('RESERVED');
  const [layout, setLayout] = useState<Layout>({ sections: [] });
  const origin = organizerPath(org) + '/venues';
  const venue = venues.find((item) => item.id === selected);
  const reserved = layout.sections.reduce((count, section) => count + (section.type === 'RESERVED' ? section.seats.length : 0), 0);

  function loadVenue(id: string) {
    setSelected('');
    if (!id) return;
    void run(async (request) => {
      const data = await request<{ draftLayout: Layout | null }>(origin + '/' + id, 'GET');
      setLayout(data.draftLayout ?? { sections: [] });
      setSelected(id);
    }, 'Venue draft loaded.');
  }

  return (
    <Panel title="Venues and seat maps">
      <form className="organizer-form form-grid" onSubmit={(event) => {
        const data = formValues(event);
        void run(async (request) => {
          const result = await request<{ id: string }>(origin, 'POST', Object.fromEntries(data));
          setSelected(result.id);
          setLayout({ sections: [] });
          router.refresh();
        }, 'Venue created.');
      }}>
        <label>Venue name<input name="name" required maxLength={120} /></label>
        <label>City<input name="city" required maxLength={80} /></label>
        <label>Venue timezone<input name="timezone" required defaultValue="Asia/Karachi" maxLength={80} /></label>
        <button type="submit" className="event-button" disabled={state.pending}>Create venue</button>
      </form>
      <label>Venue<select value={selected} disabled={state.pending} onChange={(event) => loadVenue(event.target.value)}>
        <option value="">Choose venue</option>
        {venues.map((item) => <option key={item.id} value={item.id}>{item.name}, {item.city}</option>)}
      </select></label>
      {selected && <>
        <form className="organizer-form form-grid" onSubmit={(event) => {
          const data = formValues(event);
          const name = field(data, 'name').trim();
          const stand = field(data, 'stand').trim();
          const type = field(data, 'type');
          const rows = Number(field(data, 'rows'));
          const columns = Number(field(data, 'columns'));
          const row = field(data, 'row').trim();
          const section: Section = type === 'RESERVED'
            ? { name, stand, type, seats: Array.from({ length: rows * columns }, (_, n) => ({
              row: row + (rows > 1 ? String(1 + Math.floor(n / columns)) : ''), number: String(n % columns + 1),
              x: n % columns * 24, y: Math.floor(n / columns) * 24, accessible: false,
            })) }
            : { name, stand, type: 'GENERAL_ADMISSION', capacity: Number(field(data, 'capacity')) };
          if (layout.sections.length < 80) setLayout({ sections: [...layout.sections, section] });
        }}>
          <label>Section name<input name="name" required maxLength={80} /></label>
          <label>Stand<input name="stand" maxLength={80} /></label>
          <label>Seating type<select name="type" value={layoutMode}
            onChange={(change) => setLayoutMode(change.target.value === 'RESERVED' ? 'RESERVED' : 'GENERAL_ADMISSION')}>
            <option value="RESERVED">Reserved seats</option><option value="GENERAL_ADMISSION">General admission</option>
          </select></label>
          {layoutMode === 'RESERVED' ? <>
            <label>Row label or prefix<input name="row" defaultValue="A" maxLength={20} required /></label>
            <label>Number of rows<input name="rows" type="number" min="1" max="50" defaultValue="1" required /></label>
            <label>Seats per row<input name="columns" type="number" min="1" max="100" defaultValue="10" required /></label>
          </> : <label>GA capacity<input name="capacity" type="number" min="1" max="100000" defaultValue="100" required /></label>}
          <button className="event-button" type="submit" disabled={state.pending || layout.sections.length >= 80}>Add section</button>
        </form>
        <p className="event-muted">{layout.sections.length} sections · {reserved} reserved seats</p>
        <div className="organizer-list">
          {layout.sections.map((section, index) => <fieldset key={section.name + ':' + index}>
            <legend>{section.name || 'Unnamed section'}</legend>
            <p>{section.stand && section.stand + ' · '}{section.type === 'RESERVED' ? section.seats.length + ' reserved seats' : section.capacity + ' general admission'}</p>
            {section.type === 'RESERVED' && <details>
              <summary>Edit seat positions and accessibility</summary>
              <SeatEditor seats={section.seats} pending={state.pending} update={(seatIndex, seat) => {
                setLayout({ sections: layout.sections.map((item, position) => position === index
                  ? { ...section, seats: section.seats.map((entry, i) => i === seatIndex ? seat : entry) } : item) });
              }} />
            </details>}
            <button type="button" disabled={state.pending} className="text-accent underline"
              onClick={() => setLayout({ sections: layout.sections.filter((_, i) => i !== index) })}>Remove {section.name}</button>
          </fieldset>)}
        </div>
        <div className="organizer-actions">
          <button type="button" className="event-button" disabled={state.pending || !layout.sections.length} onClick={() => {
            void run(async (request) => { await request(origin + '/' + selected + '/layout', 'PATCH', layout); }, 'Draft saved.');
          }}>Save layout draft</button>
          <button type="button" className="event-button" disabled={state.pending || !layout.sections.length} onClick={() => {
            void run(async (request) => {
              await request(origin + '/' + selected + '/versions', 'POST', layout);
              router.refresh();
            }, 'Layout version published.');
          }}>Publish saved layout</button>
        </div>
        {!!venue?.versions.length && <p className="event-muted">Published versions {venue.versions.map((version) => 'v' + version.number).join(', ')}</p>}
      </>}
      <Feedback state={state} />
    </Panel>
  );
}

const initialTier = { name: 'Standard', priceMinor: 0, colorHex: '#C5F59B', salesLimit: null };
const scheduleFields = [
  ['saleStartsAt', 'Sales start'], ['saleEndsAt', 'Sales end'], ['eventStartsAt', 'Event starts'], ['eventEndsAt', 'Event ends'],
] as const;

function EventEditor({ org, approved, venues, events }: { org: string; approved: boolean; venues: Venue[]; events: Event[] }) {
  const router = useRouter();
  const { state, run } = usePublishingRequest();
  const [versionId, setVersionId] = useState('');
  const [event, setEvent] = useState<Event | null>(null);
  const [dirty, setDirty] = useState(false);
  const [draft, setDraft] = useState<EventDraft | null>(null);
  const [tiers, setTiers] = useState<EventDraft['tiers']>([initialTier]);
  const version = venues.flatMap((venue) => venue.versions).find((item) => item.id === versionId);
  const origin = organizerPath(org) + '/events';

  function selectEvent(value: string) {
    if (!value) {
      setDirty(false);
      setDraft(null);
      setEvent(null);
      setVersionId('');
      setTiers([initialTier]);
      return;
    }
    void run(async (request) => {
      const loaded = await request<Event & { draft: EventDraft | null }>(origin + '/' + value, 'GET');
      setEvent(loaded);
      setDirty(false);
      setDraft(loaded.draft);
      setTiers(loaded.draft?.tiers ?? [initialTier]);
      setVersionId(loaded.draft?.versionId ?? '');
    }, 'Event loaded.');
  }

  return (
    <Panel title="Event setup">
      <label>Event<select value={event?.id ?? ''} disabled={state.pending} onChange={(change) => selectEvent(change.target.value)}>
        <option value="">New event</option>
        {events.map((item) => <option key={item.id} value={item.id}>{item.title} · {item.status}</option>)}
      </select></label>
      {(!event || event.status === 'DRAFT') && <form className="organizer-form" key={event?.id ?? 'new'} onChange={() => setDirty(true)} onSubmit={(submission) => {
        const data = formValues(submission);
        const venue = venues.find((item) => item.versions.some((entry) => entry.id === versionId));
        if (!venue || !version) return;
        const payload = {
          ...Object.fromEntries(data), venueId: venue.id, versionId, tiers, featured: data.get('featured') === 'on',
          sections: (version.sections ?? []).map((name, index) => ({ name, tier: field(data, 'tier-' + index) })),
        };
        void run(async (request) => {
          const result = await request<{ id: string }>(event ? origin + '/' + event.id : origin, event ? 'PATCH' : 'POST', payload);
          const saved = await request<Event & { draft: EventDraft }>(origin + '/' + result.id, 'GET');
          setEvent(saved);
          setDirty(false);
          setDraft(saved.draft);
          router.refresh();
        }, 'Event draft saved.');
      }}>
        <label>Published layout<select required value={versionId} onChange={(change) => setVersionId(change.target.value)}>
          <option value="">Choose a layout version</option>
          {venues.map((venue) => <optgroup key={venue.id} label={venue.name}>
            {venue.versions.map((item) => <option key={item.id} value={item.id}>{venue.name} · v{item.number}</option>)}
          </optgroup>)}
        </select></label>
        <label>Event title<input name="title" required maxLength={150} defaultValue={draft?.title} /></label>
        <label>Category<select name="category" defaultValue={draft?.category ?? categories[0]}>
          {categories.map((category) => <option key={category}>{category}</option>)}
        </select></label>
        <label>Description<textarea name="description" required rows={3} maxLength={5000} defaultValue={draft?.description} /></label>
        <div className="form-grid">
          <label>Currency code<input name="currency" required pattern="[A-Z]{3}" maxLength={3} defaultValue={draft?.currency ?? 'PKR'} /></label>
          {scheduleFields.map(([name, label]) => <label key={name}>{label}<input name={name} required
            placeholder="2027-02-01T18:00:00+05:00" defaultValue={draft?.[name]} /></label>)}
        </div>
        <label className="check-label"><input type="checkbox" name="featured" defaultChecked={draft?.featured} /> Highlight in discovery</label>
        <fieldset>
          <legend>Ticket tiers</legend>
          {tiers.map((tier, index) => <div key={index} className="form-grid tier-row">
            <label>Tier {index + 1} name<input value={tier.name} required maxLength={80}
              onChange={(e) => setTiers(tiers.map((item, n) => n === index ? { ...item, name: e.target.value } : item))} /></label>
            <label>Price in minor units<input type="number" min="0" max="2000000000" required value={tier.priceMinor}
              onChange={(e) => setTiers(tiers.map((item, n) => n === index ? { ...item, priceMinor: Number(e.target.value) } : item))} /></label>
            <label>Sales limit<input type="number" min="1" max="100000" value={tier.salesLimit ?? ''} placeholder="No limit"
              onChange={(e) => setTiers(tiers.map((item, n) => n === index ? { ...item, salesLimit: e.target.value ? Number(e.target.value) : null } : item))} /></label>
            <label>Tier color<input type="color" value={tier.colorHex} onChange={(e) => setTiers(tiers.map((item, n) => n === index
              ? { ...item, colorHex: e.target.value } : item))} /></label>
            {tiers.length > 1 && <button type="button" className="text-accent underline" onClick={() => setTiers(tiers.filter((_, n) => n !== index))}>Remove tier {index + 1}</button>}
          </div>)}
          <button type="button" className="text-accent underline" disabled={tiers.length >= 40}
            onClick={() => setTiers([...tiers, { ...initialTier, name: 'Tier ' + (tiers.length + 1) }])}>Add tier</button>
        </fieldset>
        {version?.sections?.map((section, index) => <label key={version.id + section}>{section} tier
          <select name={'tier-' + index} required defaultValue={draft?.sections.find((entry) => entry.name === section)?.tier ?? tiers[0]?.name}>
            {tiers.map((tier, tierIndex) => <option key={tierIndex} value={tier.name}>{tier.name || 'Unnamed tier'}</option>)}
          </select></label>)}
        <button className="event-button" type="submit" disabled={state.pending || !version?.sections?.length}>Save event draft</button>
      </form>}
      {event && <div className="organizer-actions">
        {event.status === 'DRAFT' ? <button type="button" className="event-button" disabled={state.pending || !approved || !draft || dirty} onClick={() => {
          void run(async (request) => {
            const result = await request<{ status: string }>(origin + '/' + event.id + '/publish', 'POST', draft ?? undefined);
            setEvent({ ...event, status: result.status });
            router.refresh();
          }, 'Event published.');
        }}>Publish saved event</button> : <p className="sale-label">{event.status.replaceAll('_', ' ')}</p>}
        {dirty && event.status === 'DRAFT' && <p>Save your edits before publishing.</p>}
        {!approved && event.status === 'DRAFT' && <p>Organization approval is required to publish.</p>}
        {['PUBLISHED', 'ON_SALE', 'SALES_PAUSED'].includes(event.status) && <form className="organizer-form form-grid" onSubmit={(submission) => {
          const data = formValues(submission);
          const action = field(data, 'action');
          void run(async (request) => {
            const result = await request<{ status: string }>(origin + '/' + event.id + '/status', 'PATCH', { action });
            setEvent({ ...event, status: result.status });
            router.refresh();
          }, 'Event status updated.');
        }}>
          <label>Sale action<select name="action">
            <option value={event.status === 'SALES_PAUSED' ? 'resume' : 'pause'}>{event.status === 'SALES_PAUSED' ? 'Resume sales' : 'Pause sales'}</option>
            <option value="postpone">Postpone</option><option value="cancel">Cancel event</option>
          </select></label>
          <button className="event-button" type="submit" disabled={state.pending}>Apply action</button>
        </form>}
      </div>}
      {event && approved && <PromoConfiguration key={`promo-${event.id}`} endpoint={`${origin}/${event.id}/promo`} />}
      {event && event.status !== 'DRAFT' && approved && <StaffAssignment key={event.id} eventId={event.id} />}
      <Feedback state={state} />
    </Panel>
  );
}

function PromoConfiguration({ endpoint }: { endpoint: string }) {
  const { state, run } = usePublishingRequest();
  return <form className="organizer-form" onSubmit={(submission) => {
    const data = formValues(submission);
    void run(async (request) => {
      await request(endpoint, 'POST', { code: field(data, 'code'), discountBps: Number(field(data, 'percent')) * 100,
        usageLimit: Number(field(data, 'usage')), perBuyerLimit: Number(field(data, 'perBuyer')),
        endsAt: field(data, 'endsAt'), active: data.get('active') === 'on' });
    }, 'Promo code saved.');
  }}>
    <fieldset className="organizer-form">
      <legend>Promo code</legend>
      <label>Code<input name="code" required maxLength={32} pattern="[A-Za-z0-9_\-]+" /></label>
      <label>Discount percent<input name="percent" type="number" min="1" max="100" required /></label>
      <label>Total uses<input name="usage" type="number" min="1" max="1000000" required /></label>
      <label>Uses per buyer<input name="perBuyer" type="number" min="1" max="1000000" defaultValue="1" required /></label>
      <label>Expiry with timezone (optional)<input name="endsAt" placeholder="2027-02-01T18:00:00+05:00" /></label>
      <label className="check-label"><input name="active" type="checkbox" defaultChecked /> Active</label>
      <button type="submit" className="event-button" disabled={state.pending}>Save promo code</button>
    </fieldset>
    <Feedback state={state} />
  </form>;
}

function StaffAssignment({ eventId }: { eventId: string }) {
  const { state, run } = usePublishingRequest();
  return (
    <form className="organizer-form" onSubmit={(submission) => {
      const data = formValues(submission);
      const staff = field(data, 'staff');
      const status = field(data, 'status');
      void run(async (request) => {
        await request('/api/events/' + eventId + '/staff/' + encodeURIComponent(staff), 'PATCH', { status });
      }, status === 'ACTIVE' ? 'Gate staff assigned.' : 'Gate staff access revoked.');
    }}>
      <fieldset className="organizer-form">
        <legend>Gate staff</legend>
        <label>Verified account ID<input name="staff" required pattern="[0-9A-Fa-f-]{36}" /></label>
        <label>Assignment<select name="status"><option value="ACTIVE">Grant access</option><option value="REVOKED">Revoke access</option></select></label>
        <button type="submit" className="event-button" disabled={state.pending}>Save staff assignment</button>
      </fieldset>
      <Feedback state={state} />
    </form>
  );
}
