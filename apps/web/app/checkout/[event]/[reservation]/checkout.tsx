'use client';

import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { CheckoutOrder, CheckoutPrice, CheckoutQuote } from '../../../../../../packages/contracts/src/checkout';

class CheckoutError extends Error {}

async function result<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) throw new CheckoutError(body.error);
  return body;
}

function post(url: string, payload: object, key?: string, signal?: AbortSignal) {
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
    body: JSON.stringify(payload), signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(8000)]) });
}

const messages: Record<string, string> = {
  promo_unavailable: 'That promo reached its usage limit. Review your updated total before paying.',
  promo_expired: 'That promo expired. Review your updated total before paying.',
  invalid_promo: 'Enter a valid promo code.',
  hold_unavailable: 'Your hold expired or is unavailable. Return to seat selection to start again.',
  quote_changed: 'Your total changed. Request a new quote and review it before paying.',
  verified_account_required: 'Verify your email to continue to checkout.',
  payments_unavailable: 'Test payments are temporarily unavailable.',
  zero_total_unavailable: 'This checkout requires a positive total. Review your promo code and try again.',
};

function Price({ value }: { value: CheckoutPrice }) {
  const formatter = new Intl.NumberFormat(undefined, { style: 'currency', currency: value.currency });
  const factor = 10 ** (formatter.resolvedOptions().maximumFractionDigits ?? 2);
  const rows = [['Subtotal', value.subtotalMinor], ['Promo discount', -value.discountMinor], ['Fees', value.feesMinor],
    ['Tax', value.taxMinor], ['Total', value.totalMinor]] as const;
  return <dl className="checkout-prices">{rows.map(([label, amount]) => <div key={label}><dt>{label}</dt><dd>{formatter.format(amount / factor)}</dd></div>)}</dl>;
}

function HoldTime({ seconds }: { seconds: number }) {
  return <div className="checkout-clock" aria-label="Time left on hold">
    Hold expires in {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
  </div>;
}

type Props = { event: string; reservation: string; title: string; venue: string; date: string; email: string };

function CheckoutContent({ event, reservation, title, venue, date, email }: Props) {
  const client = useQueryClient();
  const endpoint = `/api/events/${event}/reservations/${reservation}/checkout`;
  const key = ['checkout', event, reservation] as const;
  const [input, setInput] = useState('');
  const [applied, setApplied] = useState('');
  const [message, setMessage] = useState('');
  const [now, setNow] = useState(0);
  const submitting = useRef(false);
  const requestKey = useRef<{ quote: string; value: string } | null>(null);
  const order = useQuery({ queryKey: key, queryFn: async ({ signal }) => {
    const response = await fetch(endpoint, { signal });
    return response.status === 404 ? null : result<CheckoutOrder>(response);
  }, retry: false, refetchInterval: (query) => query.state.data?.status === 'PENDING' ? 2000 : false });
  const quote = useQuery({ queryKey: ['checkout-quote', event, reservation, applied], enabled: order.isSuccess && !order.data,
    queryFn: async ({ signal }) => result<CheckoutQuote>(await post(`${endpoint}/quote`, { promoCode: applied }, undefined, signal)),
    retry: false, staleTime: Infinity });
  const mutation = useMutation({ mutationFn: async (confirmed: CheckoutQuote) => {
    if (requestKey.current?.quote !== confirmed.quoteKey) {
      const storageKey = `eventseat:checkout:${confirmed.quoteKey}`;
      let value: string = crypto.randomUUID();
      try {
        value = sessionStorage.getItem(storageKey) ?? value;
        sessionStorage.setItem(storageKey, value);
      } catch { /* The in-memory key supports retries with browser storage disabled. */ }
      requestKey.current = { quote: confirmed.quoteKey, value };
    }
    return result<CheckoutOrder>(await post(endpoint, { promoCode: confirmed.promoCode, quoteKey: confirmed.quoteKey }, requestKey.current.value));
  }, onSuccess: (data) => { client.setQueryData(key, data); setMessage(''); } });

  const current = order.data;
  const timing = current ?? quote.data;
  const updated = current ? order.dataUpdatedAt : quote.dataUpdatedAt;
  const deadline = timing && (!current || current.status === 'PENDING')
    ? updated + Date.parse(timing.deadlineAt) - Date.parse(timing.serverTime) : null;
  const remaining = deadline === null ? null : Math.max(0, Math.ceil((deadline - Math.max(now, updated)) / 1000));
  const ticking = deadline !== null && remaining !== 0;
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [ticking]);

  async function pay(confirmed: CheckoutQuote) {
    if (submitting.current) return;
    if (deadline !== null && Date.now() >= deadline) {
      setNow(Date.now());
      return;
    }
    submitting.current = true;
    setMessage('');
    try {
      await mutation.mutateAsync(confirmed);
    } catch (error) {
      await order.refetch();
      const code = error instanceof CheckoutError ? error.message : '';
      setMessage(messages[code] ?? 'Checkout could not be confirmed. Retry to check your order.');
      if (['quote_changed', 'promo_unavailable', 'promo_expired', 'invalid_promo'].includes(code)) {
        setApplied('');
        setInput('');
        await client.invalidateQueries({ queryKey: ['checkout-quote', event, reservation] });
      }
    } finally {
      submitting.current = false;
    }
  }

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage('');
    const code = input.trim();
    if (code === applied) void quote.refetch();
    else setApplied(code);
  }

  const price = current?.price ?? quote.data?.price;
  const error = order.error ?? quote.error;
  const expired = current?.status === 'EXPIRED' || error?.message === 'hold_unavailable' || remaining === 0;
  return <div className="commerce-grid">
    <div className="commerce-stack">
      <section className="commerce-panel checkout-event"><h2>{title}</h2><p>{venue}</p><p>{date}</p></section>
      <section className="commerce-panel"><h2>Buyer details</h2><p>{email}</p></section>
      {timing?.tickets?.length ? <section className="commerce-panel"><h2>Selected tickets</h2>
        <ul>{timing.tickets.map((ticket) => <li className="wallet-receipt" key={ticket.id}>
          <span>{ticket.section} · {ticket.tier}{ticket.seat && ` · Row ${ticket.row} · Seat ${ticket.seat}`}</span>
          <span>×{ticket.quantity}</span></li>)}</ul>
      </section> : null}
      {!current && !expired && <section className="commerce-panel"><h2>Promo code</h2>
        <form className="commerce-form" onSubmit={apply}><label htmlFor="promo-code">Promo code</label>
          <div><input id="promo-code" maxLength={32} value={input} onChange={(event) => setInput(event.target.value)} />
            <button type="submit" disabled={quote.isFetching || mutation.isPending}>Apply</button></div>
        </form>
        {quote.data?.promoCode && !quote.isError && <p role="status">{quote.data.promoCode} applied</p>}
      </section>}
      {(!current || current.status === 'PENDING') && !expired && <section className="commerce-panel">
        <h2>Payment method</h2><p>Pay by card on Stripe Checkout.</p>
      </section>}
    </div>
    <aside className="commerce-panel checkout-summary" aria-label="Order summary">
      <h2>Order summary</h2>
      {!expired && remaining !== null && <HoldTime seconds={remaining} />}
      {price && <Price value={price} />}
      {message && <p role="alert">{message}</p>}
      {(order.isPending || (!current && quote.isFetching)) && <p role="status">Loading your order…</p>}
      {error && !expired && <p role="alert">{messages[error.message] ?? 'Connection lost. Retry to load the latest order status.'}</p>}
      {error && !expired && <button type="button" onClick={() => void (order.isError ? order.refetch() : quote.refetch())}>Retry</button>}
      {expired && <><p role="status">Your hold expired.</p><Link href={`/events/${event}/tickets`}>Back to seat selection</Link></>}
      {current?.status === 'PAID' && <><p role="status">Payment confirmed. Your tickets are ready.</p><Link className="event-button" href="/my-tickets">View my tickets</Link></>}
      {current?.status === 'FAILED' && <><p role="alert">Payment could not be completed.</p><Link href={`/events/${event}/tickets`}>Back to seat selection</Link></>}
      {!expired && current?.status === 'PENDING' && <><p role="status">{current.paymentUrl ? 'Awaiting payment confirmation' : 'Preparing secure checkout…'}</p>
        {current.paymentUrl && !order.isError && <a href={current.paymentUrl} className="event-button" rel="noreferrer" onClick={(event) => {
          if (deadline !== null && Date.now() >= deadline) {
            event.preventDefault();
            setNow(Date.now());
          }
        }}>Open Stripe Checkout</a>}</>}
      {!current && quote.data && !expired && !quote.isError && <button type="button" className="event-button" disabled={mutation.isPending || quote.isFetching}
        onClick={() => void pay(quote.data)}>{mutation.isPending ? 'Preparing checkout…' : 'Pay securely'}</button>}
    </aside>
  </div>;
}

export function Checkout(props: Props) {
  const [client] = useState(() => new QueryClient());
  return <QueryClientProvider client={client}><CheckoutContent {...props} /></QueryClientProvider>;
}
