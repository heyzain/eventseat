'use client';

import { memo, Profiler, useMemo, useState } from 'react';
import type { CSSProperties, KeyboardEvent, MouseEvent } from 'react';
import type { InventorySeat, InventorySnapshot, SeatStatus } from '../../../../../../packages/contracts/src/inventory';

const SeatNode = memo(function SeatNode({ id, x, y, status, label, color, chosen, first }:
  { id: string; x: number; y: number; status: SeatStatus; label: string; color: string; chosen: boolean; first: boolean }) {
  return <g data-seat-id={id} data-status={status} className="ticket-seat" role="button" tabIndex={first ? 0 : -1}
    aria-label={label} aria-disabled={status !== 'AVAILABLE' && !chosen} aria-pressed={chosen}
    style={{ '--seat-tier': color } as CSSProperties} transform={`translate(${x} ${y})`}>
    <circle r="10" className="ticket-seat-target" />
    {status === 'HELD' ? <rect x="-5" y="-5" width="10" height="10" rx="2" className="ticket-seat-mark" />
      : <circle r="5.5" className="ticket-seat-mark" />}
    {status === 'SOLD' && <path d="M-3 -3L3 3M3 -3L-3 3" />}
    {status === 'BLOCKED' && <path d="M-4 3L4 -3" />}
    <title>{label}</title>
  </g>;
});

function seatsIn(sectionSeats: InventorySeat[]) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const seat of sectionSeats) {
    minX = Math.min(minX, seat.x); maxX = Math.max(maxX, seat.x);
    minY = Math.min(minY, seat.y); maxY = Math.max(maxY, seat.y);
  }
  return `${minX - 14} ${minY - 14} ${maxX - minX + 28} ${maxY - minY + 28}`;
}

export function SeatMap({ sections, seatIds, byId, colors, selected, toggle }:
  { sections: InventorySnapshot['sections']; seatIds: string[]; byId: Record<string, InventorySeat>;
    colors: Record<string, string>; selected: Set<string>; toggle: (id: string) => void }) {
  const [zoom, setZoom] = useState(1);
  const grouped = useMemo(() => {
    const result = new Map<string, string[]>();
    for (const id of seatIds) {
      const section = byId[id]?.sectionId;
      if (!section) continue;
      const group = result.get(section) ?? [];
      if (!result.has(section)) result.set(section, group);
      group.push(id);
    }
    return result;
  }, [byId, seatIds]);

  function click(event: MouseEvent<HTMLDivElement>) {
    const id = (event.target as Element).closest('[data-seat-id]')?.getAttribute('data-seat-id');
    if (id) toggle(id);
  }

  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    const target = (event.target as Element).closest<SVGGElement>('[data-seat-id]');
    if (!target) return;
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      const id = target.dataset.seatId;
      if (id) toggle(id);
    }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const list = Array.from(target.ownerSVGElement?.querySelectorAll<SVGGElement>('[data-seat-id]') ?? []);
    const current = list.indexOf(target);
    const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1 : (current + step + list.length) % list.length;
    const next = list[index];
    if (next) { target.tabIndex = -1; next.tabIndex = 0; next.focus(); }
  }

  return <>
    <div className="ticket-map-tools" aria-label="Seat map zoom">
      <button type="button" aria-label="Zoom out" onClick={() => setZoom((n) => Math.max(.75, n - .25))}>−</button>
      <button type="button" onClick={() => setZoom(1)}>Reset view</button>
      <button type="button" aria-label="Zoom in" onClick={() => setZoom((n) => Math.min(2, n + .25))}>+</button>
    </div>
    <Profiler id="seat-map" onRender={(_id, _phase, actualDuration, _baseDuration, _startTime, commitTime) => {
      performance.measure('eventseat:seat-map-commit', { start: Math.max(0, commitTime - actualDuration), end: commitTime });
    }}>
    <div className="ticket-map-pan" tabIndex={0} aria-label="Scrollable seat map">
      <div className="ticket-arena" style={{ width: `${Math.round(zoom * 100)}%` }} onClick={click} onKeyDown={keyboard}>
        <div className="ticket-stage">Stage</div>
        <div className="ticket-section-grid">
          {sections.filter(({ id }) => grouped.has(id)).map((section) => {
            const seats = grouped.get(section.id)!.map((id) => byId[id]!);
            return <section key={section.id} className="ticket-map-section">
              <h3>{section.name}</h3>
              <svg viewBox={seatsIn(seats)} role="group" aria-label={section.name}>
                {seats.map((seat, index) => <SeatNode key={seat.id} {...{ id: seat.id, x: seat.x, y: seat.y, status: seat.status }}
                  color={colors[seat.tierId] ?? 'currentColor'} chosen={selected.has(seat.id)} first={index === 0}
                  label={`${section.name}, row ${seat.row}, seat ${seat.number}${seat.accessible ? ', wheelchair accessible' : ''}, ${seat.status.toLowerCase()}`} />)}
              </svg>
            </section>;
          })}
        </div>
      </div>
    </div>
    </Profiler>
  </>;
}
