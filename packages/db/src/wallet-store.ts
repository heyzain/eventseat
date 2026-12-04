import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { Wallet, WalletTicket } from '../../contracts/src/wallet.ts';
import { ticketCredential } from '../../core/src/commerce/credential.ts';
import { AccessError } from '../../core/src/identity/credentials.ts';
import { reservationKey } from '../../core/src/inventory/selection.ts';
import { canFinish, clock, lockEvent, retryable } from './reservation-store.ts';

interface Transfer { id: string; ticket_id: string; sender_id: string; recipient_id: string; status: string; expires_at: Date }
interface Ticket { id: string; owner_id: string; status: string; checked_in_at: Date | null }

const missing = () => new AccessError(404, 'not_found');
const blocked = () => new AccessError(409, 'transfer_unavailable');
const ready = (ticket: Ticket) => ticket.status === 'ACTIVE' && !ticket.checked_in_at;

async function lockTicket(client: PoolClient, id: string) {
  const { rows: [root] } = await client.query<{ event_id: string }>(`SELECT o.event_id FROM tickets t JOIN orders o ON o.id=t.order_id
    WHERE t.id=$1 AND o.status='PAID'`, [id]);
  if (!root) throw missing();
  const event = await lockEvent(client, root.event_id);
  const { rows: [ticket] } = await client.query<Ticket>('SELECT * FROM tickets WHERE id=$1 FOR NO KEY UPDATE', [id]);
  if (!ticket) throw missing();
  return { event, ticket };
}

export function walletStore(pool: Pool, key: string) {
  async function list(actor: string): Promise<Wallet> {
    const [owned, pending, purchases] = await Promise.all([
      pool.query<Omit<WalletTicket, 'startsAt'> & { startsAt: Date }>(`SELECT t.id,e.id AS "eventId",e.title,v.name AS venue,
        e.event_starts_at AS "startsAt",e.timezone,s.name AS section,k.name AS tier,vs.row_label AS row,vs.seat_number AS seat,
        (e.event_ends_at<=clock_timestamp() OR t.checked_in_at IS NOT NULL) AS past,
        CASE WHEN t.status='ACTIVE' AND t.checked_in_at IS NOT NULL THEN 'CHECKED_IN' ELSE t.status END AS status,
        (t.status='ACTIVE' AND t.checked_in_at IS NULL AND e.event_ends_at>clock_timestamp()
          AND e.status IN ('PUBLISHED','ON_SALE','SALES_PAUSED','SALES_CLOSED') AND org.verified_status='APPROVED') AS "canTransfer",
        p.id AS "pendingTransfer"
        FROM tickets t JOIN orders o ON o.id=t.order_id JOIN events e ON e.id=o.event_id JOIN venues v ON v.id=e.venue_id
        JOIN organizations org ON org.id=e.organization_id JOIN reservation_items i ON i.id=t.reservation_item_id
        JOIN ticket_tiers k ON k.id=i.tier_id LEFT JOIN event_seats es ON es.id=i.event_seat_id
        LEFT JOIN venue_seats vs ON vs.id=es.venue_seat_id JOIN venue_sections s ON s.id=coalesce(i.section_id,vs.section_id)
        LEFT JOIN ticket_transfers p ON p.ticket_id=t.id AND p.status='PENDING' AND p.expires_at>clock_timestamp()
        WHERE t.owner_id=$1 AND o.status='PAID' ORDER BY e.event_starts_at,t.id`, [actor]),
      pool.query<{ id: string; title: string; expires_at: Date }>(`SELECT p.id,e.title,p.expires_at FROM ticket_transfers p
        JOIN tickets t ON t.id=p.ticket_id JOIN orders o ON o.id=t.order_id JOIN events e ON e.id=o.event_id
        WHERE p.recipient_id=$1 AND p.status='PENDING' AND p.expires_at>clock_timestamp() ORDER BY p.expires_at,p.id`, [actor]),
      pool.query<{ id: string; title: string; observed_at: Date; total_minor: string; currency: string }>(`SELECT o.id,e.title,c.observed_at,o.total_minor,o.currency
        FROM orders o JOIN events e ON e.id=o.event_id JOIN payment_captures c ON c.order_id=o.id AND c.status='APPLIED'
        WHERE o.buyer_id=$1 AND o.status='PAID' ORDER BY c.observed_at DESC,o.id`, [actor]),
    ]);
    return { tickets: owned.rows.map((ticket) => ({ ...ticket, startsAt: ticket.startsAt.toISOString() })),
      incoming: pending.rows.map((row) => ({ id: row.id, title: row.title, expiresAt: row.expires_at.toISOString() })),
      receipts: purchases.rows.map((row) => ({ id: row.id, title: row.title, purchasedAt: row.observed_at.toISOString(),
        totalMinor: Number(row.total_minor), currency: row.currency })) };
  }

  async function credential(id: string, actor: string) {
    const { rows: [row] } = await pool.query<{ credential_nonce: string; credential_hash: string }>(`SELECT t.credential_nonce,t.credential_hash
      FROM tickets t JOIN orders o ON o.id=t.order_id JOIN events e ON e.id=o.event_id WHERE t.id=$1 AND t.owner_id=$2
      AND t.status='ACTIVE' AND t.checked_in_at IS NULL AND o.status='PAID' AND e.status IN ('PUBLISHED','ON_SALE','SALES_PAUSED','SALES_CLOSED')`,
    [id, actor]);
    if (!row) throw missing();
    const current = ticketCredential(key, id, row.credential_nonce);
    if (current.hash !== row.credential_hash) throw new Error('Ticket credential key mismatch');
    return current.token;
  }

  function startTransfer(id: string, actor: string, rawEmail: unknown, rawKey: unknown) {
    const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AccessError(400, 'invalid_email');
    const request = reservationKey(rawKey);
    return retryable(pool, async (client) => {
      const { event, ticket } = await lockTicket(client, id);
      const prior = (await client.query<Transfer & { email: string }>(`SELECT p.*,u.email FROM ticket_transfers p
        JOIN users u ON u.id=p.recipient_id WHERE p.sender_id=$1 AND p.request_key=$2`, [actor, request])).rows[0];
      if (prior) {
        if (prior.ticket_id !== id || prior.email !== email) throw new AccessError(409, 'idempotency_conflict');
        return { id: prior.id };
      }
      if (ticket.owner_id !== actor) throw missing();
      const now = await clock(client);
      if (!ready(ticket) || !canFinish(event, now)) throw blocked();
      const recipient = (await client.query<{ id: string }>(`SELECT id FROM users WHERE email=$1 AND status='ACTIVE'
        AND email_verified_at IS NOT NULL AND id<>$2`, [email, actor])).rows[0];
      if (!recipient) throw new AccessError(409, 'recipient_unavailable');
      await client.query("UPDATE ticket_transfers SET status='EXPIRED' WHERE ticket_id=$1 AND status='PENDING' AND expires_at<=$2", [id, now]);
      if ((await client.query("SELECT id FROM ticket_transfers WHERE ticket_id=$1 AND status='PENDING'", [id])).rowCount) throw blocked();
      const result = await client.query<{ id: string }>(`INSERT INTO ticket_transfers(ticket_id,sender_id,recipient_id,request_key,expires_at)
        VALUES ($1,$2,$3,$4,least($5::timestamptz+interval '24 hours',$6)) ON CONFLICT (sender_id,request_key) DO NOTHING RETURNING id`,
      [id, actor, recipient.id, request, now, event.event_ends_at]);
      if (!result.rows[0]) throw new AccessError(409, 'idempotency_conflict');
      return result.rows[0];
    });
  }

  function resolveTransfer(id: string, actor: string, accept: boolean) {
    return retryable(pool, async (client) => {
      const column = accept ? 'recipient_id' : 'sender_id';
      const initial = (await client.query<Transfer>(`SELECT * FROM ticket_transfers WHERE id=$1 AND ${column}=$2`, [id, actor])).rows[0];
      if (!initial) throw missing();
      const { ticket, event } = await lockTicket(client, initial.ticket_id);
      const invite = (await client.query<Transfer>('SELECT * FROM ticket_transfers WHERE id=$1 FOR NO KEY UPDATE', [id])).rows[0]!;
      const next = accept ? 'ACCEPTED' : 'CANCELED';
      if (invite.status === next) return { id };
      if (invite.status !== 'PENDING' || ticket.owner_id !== invite.sender_id) throw blocked();
      if (accept) {
        const now = await clock(client);
        if (!ready(ticket) || now >= invite.expires_at || !canFinish(event, now)) throw blocked();
        const nonce = randomUUID();
        await client.query('UPDATE tickets SET owner_id=$2,credential_nonce=$3,credential_hash=$4 WHERE id=$1',
          [ticket.id, actor, nonce, ticketCredential(key, ticket.id, nonce).hash]);
      }
      await client.query('UPDATE ticket_transfers SET status=$2 WHERE id=$1', [id, next]);
      return { id };
    });
  }

  return { list, credential, startTransfer, acceptTransfer: (id: string, actor: string) => resolveTransfer(id, actor, true),
    cancelTransfer: (id: string, actor: string) => resolveTransfer(id, actor, false) };
}
