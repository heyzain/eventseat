'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GASelection, Hold, InventorySnapshot } from '../../../../../../packages/contracts/src/inventory';
import { SeatMap } from './seat-map';
import { useLiveInventory } from './live-inventory';

function HoldClock({ until, ended }: { until: number; ended: () => void }) {
  const [seconds, setSeconds] = useState(() => Math.max(0, Math.ceil((until - Date.now()) / 1000)));
  useEffect(() => {
    const update = () => {
      const remaining = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      setSeconds(remaining);
      if (!remaining) ended();
    };
    update();
    const timer = setInterval(update, 500);
    return () => clearInterval(timer);
  }, [ended, until]);
  return <div className="ticket-timer">
    <p>Hold expires in <span>{String(Math.floor(seconds / 60)).padStart(2, '0')}:{String(seconds % 60).padStart(2, '0')}</span></p>
    <progress aria-label="Time left on hold" max={600} value={seconds} />
  </div>;
}

function Picker({ event, initial, signedIn }: { event: string; initial: InventorySnapshot; signedIn: boolean }) {
  const { inventory, connected, refresh } = useLiveInventory(event, initial);
  const [selected, select] = useState<string[]>([]);
  const [ga, setGa] = useState<GASelection[]>([]);
  const [hold, setHold] = useState<{ value: Hold; localDeadline: number }>();
  const [pending, setPending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [message, setMessage] = useState('');
  const busy = useRef(false);
  const request = useRef<{ fingerprint: string; key: string }>(null);
  const byId = useMemo(() => Object.fromEntries(inventory.seats.map((item) => [item.id, item])), [inventory.seats]);
  const seatIds = useMemo(() => inventory.seats.map(({ id }) => id), [inventory.seats]);
  const tiers = useMemo(() => Object.fromEntries(inventory.tiers.map((tier) => [tier.id, tier])), [inventory.tiers]);
  const colors = useMemo(() => Object.fromEntries(inventory.tiers.map((tier) => [tier.id, tier.color])), [inventory.tiers]);
  const sectionNames = useMemo(() => Object.fromEntries(inventory.sections.map((section) => [section.id, section.name])), [inventory.sections]);
  const chosen = useMemo(() => new Set(selected), [selected]);
  const gaUnits = ga.reduce((n, item) => n + item.quantity, 0);
  const unitCount = selected.length + gaUnits;
  const total = selected.reduce((n, id) => n + (tiers[byId[id]?.tierId ?? '']?.priceMinor ?? 0), 0) +
    ga.reduce((n, item) => n + (tiers[item.tierId]?.priceMinor ?? 0) * item.quantity, 0);
  const currency = useMemo(() => new Intl.NumberFormat(undefined, { style: 'currency', currency: inventory.currency }), [inventory.currency]);
  const money = (minor: number) => currency.format(minor / 10 ** (currency.resolvedOptions().maximumFractionDigits ?? 2));
  const reservationUrl = `/api/events/${event}/reservations`;
  const unavailable = selected.some((id) => byId[id]?.status !== 'AVAILABLE') ||
    ga.some((item) => item.quantity > (inventory.generalAdmission.find((bucket) =>
      bucket.sectionId === item.sectionId && bucket.tierId === item.tierId)?.available ?? 0));

  const toggle = useCallback((id: string) => {
    if (hold || busy.current || uncertain) return;
    if (chosen.has(id)) { select((current) => current.filter((seat) => seat !== id)); return; }
    if (unitCount >= 6 || byId[id]?.status !== 'AVAILABLE') return;
    select((current) => [...current, id]);
  }, [byId, chosen, hold, uncertain, unitCount]);

  const clearHold = useCallback((text: string) => {
    setHold(undefined);
    select([]);
    setGa([]);
    setUncertain(false);
    request.current = null;
    setMessage(text);
  }, []);
  const expired = useCallback(() => clearHold('Your hold expired. Select tickets again.'), [clearHold]);

  async function reserve() {
    if (busy.current || !unitCount || (!uncertain && (!connected || unavailable || !inventory.bookable))) return;
    busy.current = true;
    setPending(true);
    setMessage('');
    const fingerprint = JSON.stringify({ seatIds: [...selected].sort(), generalAdmission: ga });
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, key: crypto.randomUUID() };
    try {
      const response = await fetch(reservationUrl, {
        method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': request.current.key },
        body: fingerprint, signal: AbortSignal.timeout(8000),
      });
      if (response.ok) {
        const value: Hold = await response.json();
        setUncertain(false);
        const remaining = Date.parse(value.checkoutDeadlineAt ?? value.expiresAt) - Date.parse(value.serverTime);
        if (remaining <= 0 || value.status !== 'ACTIVE') expired();
        else setHold({ value, localDeadline: Date.now() + remaining });
      } else {
        const failure = await response.json().catch(() => ({}));
        if (response.status >= 500) {
          setUncertain(true);
          setMessage('Could not confirm the hold. Retry to check the same request.');
          return;
        }
        // A throttled or unauthenticated retry may have been rejected before lookup.
        if (response.status !== 429 && response.status !== 401) setUncertain(false);
        if (failure.error === 'inventory_conflict') setMessage('Some tickets are no longer available. Update your selection.');
        else if (failure.error === 'verified_account_required') setMessage('Verify your email before holding tickets.');
        else if (failure.error === 'hold_cap_reached') setMessage('You already have an active hold. Release it or wait for it to expire.');
        else if (response.status === 401) setMessage('Your session expired. Sign in again to hold tickets.');
        else setMessage('Could not hold tickets. Try again.');
        void refresh().catch(() => {});
      }
    } catch {
      setUncertain(true);
      setMessage('Could not confirm the hold. Retry to check the same request.');
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  async function release() {
    if (!hold || busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      const response = await fetch(`${reservationUrl}/${hold.value.id}/release`, { method: 'POST', signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error();
      clearHold('Hold released.');
      void refresh().catch(() => {});
    } catch {
      setMessage('Could not confirm release. Try again.');
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return <>
    <section className="ticket-map-panel" aria-labelledby="seat-map-title">
      <div className="ticket-map-heading"><h2 id="seat-map-title">Select seats</h2>
        <p role="status">{connected ? inventory.bookable ? 'Live availability' : 'Sales unavailable' : 'Reconnecting to availability…'}</p>
      </div>
      {inventory.seats.length ? <SeatMap sections={inventory.sections} {...{ seatIds, byId, colors, selected: chosen, toggle }} />
        : !inventory.generalAdmission.length && <p>No seats or general admission tickets are listed.</p>}
      {inventory.generalAdmission.length > 0 && <div className="ticket-ga">
        <h3>General admission</h3>
        {inventory.generalAdmission.map((bucket) => {
          const chosenQuantity = ga.find((item) => item.sectionId === bucket.sectionId && item.tierId === bucket.tierId)?.quantity ?? 0;
          const limit = Math.min(bucket.available, 6 - unitCount + chosenQuantity);
          return <label key={bucket.sectionId + bucket.tierId}>
            <span>{sectionNames[bucket.sectionId]} · {tiers[bucket.tierId]?.name} <small>{bucket.available} available</small></span>
            <select value={chosenQuantity} disabled={Boolean(hold) || pending || uncertain}
              onChange={(e) => {
                const quantity = Number(e.target.value);
                setGa((items) => {
                  const rest = items.filter((item) => item.sectionId !== bucket.sectionId || item.tierId !== bucket.tierId);
                  return quantity ? [...rest, { sectionId: bucket.sectionId, tierId: bucket.tierId, quantity }] : rest;
                });
              }}>
              {Array.from({ length: Math.max(chosenQuantity, limit) + 1 }, (_, quantity) => <option key={quantity}
                disabled={quantity > limit && quantity !== chosenQuantity} value={quantity}>{quantity}</option>)}
            </select>
          </label>;
        })}
      </div>}
      <ul className="ticket-legend" aria-label="Seat map legend">
        {inventory.tiers.map((tier) => <li key={tier.id}><span className="tier-dot" style={{ background: tier.color }} />
          <span>{tier.name} <small>{money(tier.priceMinor)}</small></span></li>)}
        <li>■ Held</li><li>× Sold</li><li>╱ Blocked</li>
      </ul>
    </section>
    <aside className="ticket-summary" aria-labelledby="selection-title">
      <div className="ticket-map-heading"><h2 id="selection-title">Your selection</h2><span>{unitCount} / 6</span></div>
      <ul className="ticket-selection-list">
        {selected.map((id) => {
          const seat = byId[id];
          if (!seat) return null;
          const label = `${sectionNames[seat.sectionId]} · Row ${seat.row} · Seat ${seat.number}`;
          return <li key={id}><span>{label}</span><button type="button" aria-label={`Remove ${label}`} disabled={Boolean(hold) || pending || uncertain} onClick={() => toggle(id)}>×</button></li>;
        })}
        {ga.map((item) => <li key={item.sectionId + item.tierId}><span>{sectionNames[item.sectionId]} · {tiers[item.tierId]?.name} × {item.quantity}</span></li>)}
        {!unitCount && <li>Choose up to six tickets.</li>}
      </ul>
      <p className="ticket-total"><span>Ticket subtotal</span><strong>{money(total)}</strong></p>
      {message && <p role="status">{message}</p>}
      {!hold && !uncertain && unavailable && <p role="status">Review unavailable tickets in your selection.</p>}
      {hold ? <>
        <HoldClock until={hold.localDeadline} ended={expired} />
        <Link className="event-button" href={`/checkout/${event}/${hold.value.id}`}>Continue to checkout</Link>
        <button className="event-button" disabled={pending} onClick={() => void release()}>Release hold</button>
      </> : signedIn
        ? <button className="event-button" disabled={pending || !unitCount || (!uncertain && (!connected || !inventory.bookable || unavailable))}
          onClick={() => void reserve()}>{pending ? 'Holding tickets…' : uncertain ? 'Retry hold request' : 'Hold tickets'}</button>
        : <Link className="event-button" href="/sign-in">Sign in to hold tickets</Link>}
    </aside>
  </>;
}

export function TicketPicker(props: { event: string; initial: InventorySnapshot; signedIn: boolean }) {
  const [client] = useState(() => new QueryClient());
  return <QueryClientProvider client={client}><Picker {...props} /></QueryClientProvider>;
}
