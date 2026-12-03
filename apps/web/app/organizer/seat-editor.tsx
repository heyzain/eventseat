'use client';

import { memo, useState } from 'react';
import type { Seat } from '../../../../packages/contracts/src/publishing';

const pageSize = 48;
const SeatNode = memo(function SeatNode({ x, y, accessible }: { x: number; y: number; accessible: boolean }) {
  return <span className={accessible ? 'preview-seat accessible' : 'preview-seat'} style={{ left: x + '%', top: y + '%' }} />;
});

export function SeatEditor({ seats, pending, update }: { seats: Seat[]; pending: boolean; update: (index: number, seat: Seat) => void }) {
  const [page, setPage] = useState(0);
  const maxX = Math.max(24, ...seats.map((seat) => seat.x)) + 24;
  const maxY = Math.max(24, ...seats.map((seat) => seat.y)) + 24;
  const start = page * pageSize;
  return (
    <>
      <div className="seat-preview" aria-hidden="true">
        {seats.slice(0, 384).map((seat) => <SeatNode key={seat.row + ':' + seat.number}
          x={100 * (seat.x + 4) / maxX} y={100 * (seat.y + 4) / maxY} accessible={seat.accessible} />)}
      </div>
      {seats.length > 384 && <p className="event-muted">Preview shows the first 384 seats. All seats are available in the editor.</p>}
      <div className="organizer-list">
        {seats.slice(start, start + pageSize).map((seat, index) => (
          <fieldset key={seat.row + ':' + seat.number}>
            <legend>Row {seat.row}, seat {seat.number}</legend>
            <div className="form-grid">
              <label>X position<input type="number" min="0" max="10000" value={seat.x} disabled={pending}
                onChange={(event) => update(start + index, { ...seat, x: Number(event.target.value) })} /></label>
              <label>Y position<input type="number" min="0" max="10000" value={seat.y} disabled={pending}
                onChange={(event) => update(start + index, { ...seat, y: Number(event.target.value) })} /></label>
            </div>
            <label className="check-label"><input type="checkbox" checked={seat.accessible} disabled={pending}
              onChange={(event) => update(start + index, { ...seat, accessible: event.target.checked })} /> Accessible seat</label>
          </fieldset>
        ))}
      </div>
      {seats.length > pageSize && <div className="organizer-actions" aria-label="Seat editor pages">
        <button type="button" className="event-button" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous seats</button>
        <button type="button" className="event-button" disabled={start + pageSize >= seats.length} onClick={() => setPage(page + 1)}>Next seats</button>
      </div>}
    </>
  );
}
