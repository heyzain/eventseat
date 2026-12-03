import { EventHeader } from './discover-ui';

export default function Loading() {
  return (
    <>
      <EventHeader />
      <main className="discover-shell event-results">
        <p role="status">Loading events…</p>
        <div aria-hidden="true" className="event-grid">
          <div className="event-card placeholder-card" />
          <div className="event-card placeholder-card" />
          <div className="event-card placeholder-card" />
        </div>
      </main>
    </>
  );
}
