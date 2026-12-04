import Image from 'next/image';
import Link from 'next/link';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import type { Wallet, WalletTicket } from '../../../../packages/contracts/src/wallet';
import { serverApi } from '../../lib/api';
import { EventHeader } from '../discover-ui';
import { TransferAction } from './transfer';

const statusLabel = { ACTIVE: 'Active', REFUNDED: 'Refunded', VOID: 'Cancelled', CHECKED_IN: 'Checked in' };

function placement(ticket: WalletTicket) {
  return [ticket.section, ticket.tier, ticket.row && `Row ${ticket.row}`, ticket.seat && `Seat ${ticket.seat}`].filter(Boolean).join(' · ');
}

function Pass({ ticket }: { ticket: WalletTicket }) {
  const path = `/api/ticket-pass/${ticket.id}`;
  const date = new Intl.DateTimeFormat('en', { dateStyle: 'full', timeStyle: 'short', timeZone: ticket.timezone });
  return <article className="commerce-panel ticket-preview" aria-labelledby="ticket-title">
    <div className="ticket-paper">
      <h2 id="ticket-title">{ticket.title}</h2><p>{placement(ticket)}</p>
      {ticket.status === 'ACTIVE' && <Image unoptimized src={path} alt="Scannable ticket QR code" width={240} height={240} loading="eager" />}
      <p>{statusLabel[ticket.status]}</p>
    </div>
    <div className="commerce-stack"><div><h3>{ticket.venue}</h3><time dateTime={ticket.startsAt}>{date.format(new Date(ticket.startsAt))}</time></div>
      {ticket.status === 'ACTIVE' && <a className="event-button" href={`${path}?download`}>Download QR ticket</a>}
      {ticket.pendingTransfer && <TransferAction id={ticket.pendingTransfer} action="cancel" />}
      {!ticket.pendingTransfer && ticket.canTransfer && <TransferAction id={ticket.id} action="send" />}
    </div>
  </article>;
}

export default async function MyTickets({ searchParams }: { searchParams: Promise<{ ticket?: string; filter?: string }> }) {
  const [selected, requestHeaders] = await Promise.all([searchParams, headers()]);
  const response = await serverApi('/api/my-tickets', requestHeaders.get('cookie') ?? undefined).catch(() => null);
  if (response?.status === 401) redirect('/sign-in');
  const wallet: Wallet | null = response?.ok ? await response.json() : null;
  const filter = selected.filter === 'past' || selected.filter === 'cancelled' ? selected.filter : 'upcoming';
  const list = wallet?.tickets.filter((ticket) => {
    const cancelled = ticket.status === 'VOID' || ticket.status === 'REFUNDED';
    if (filter === 'cancelled') return cancelled;
    return !cancelled && (filter === 'past' ? ticket.past : !ticket.past);
  }) ?? [];
  const active = list.find(({ id }) => id === selected.ticket) ?? list[0];
  return <><EventHeader /><main className="discover-shell commerce-shell">
    <h1>My tickets</h1>
    {!wallet ? <p role="alert">{response?.status === 403 ? 'Verify your email to access your tickets.' : 'Your wallet is temporarily unavailable. Reload to try again.'}</p>
      : <>
        {wallet.incoming.length > 0 && <section className="commerce-panel"><h2>Incoming transfers</h2>
          <ul>{wallet.incoming.map((transfer) => <li className="wallet-receipt" key={transfer.id}><span>{transfer.title}</span>
            <TransferAction id={transfer.id} action="accept" /></li>)}</ul>
        </section>}
        <div className="commerce-grid wallet-grid">
          <section className="commerce-stack" aria-label="Tickets">
            <nav className="checkout-steps" aria-label="Filter tickets">
              {(['upcoming', 'past', 'cancelled'] as const).map((item) => <Link key={item} href={`/my-tickets?filter=${item}`}
                aria-current={item === filter ? 'page' : undefined}>{item.charAt(0).toUpperCase() + item.slice(1)}</Link>)}
            </nav>
            {list.length ? <ul className="commerce-stack">{list.map((ticket) => <li key={ticket.id}>
              <Link className="commerce-panel wallet-ticket" href={`/my-tickets?filter=${filter}&ticket=${ticket.id}`}
                aria-current={active?.id === ticket.id ? 'true' : undefined}><strong>{ticket.title}</strong><span>{placement(ticket)}</span></Link>
            </li>)}</ul> : <p>No {filter} tickets. <Link href="/">Discover events</Link></p>}
          </section>
          {active && <Pass ticket={active} key={active.id} />}
        </div>
        {wallet.receipts.length > 0 && <section className="commerce-panel wallet-receipts"><h2>Receipts</h2>
          <ul>{wallet.receipts.map((receipt) => {
            const format = new Intl.NumberFormat('en', { style: 'currency', currency: receipt.currency });
            return <li className="wallet-receipt" key={receipt.id}><span>{receipt.title}</span>
              <time dateTime={receipt.purchasedAt}>{new Date(receipt.purchasedAt).toLocaleDateString('en')}</time>
              <strong>{format.format(receipt.totalMinor / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2))}</strong></li>;
          })}</ul>
        </section>}
      </>}
  </main></>;
}
