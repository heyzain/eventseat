import type { Pool } from 'pg';
import { transaction } from './transaction.ts';

interface Message { id: string; email: string; purpose: 'verify' | 'reset' }
interface Receipt {
  id: string;
  order_id: string;
  email: string;
  title: string;
  total_minor: string;
  currency: string;
}

export async function captureAccountMail(pool: Pool, capture: (message: Message) => Promise<void>) {
  return transaction(pool, async (client) => {
    const result = await client.query<Message>(`SELECT t.id, u.email, t.purpose
      FROM account_mail m JOIN account_tokens t ON t.id=m.token_id JOIN users u ON u.id=t.user_id
      WHERE m.captured_at IS NULL AND t.expires_at>clock_timestamp() AND t.consumed_at IS NULL AND u.status='ACTIVE'
      ORDER BY t.expires_at,t.id LIMIT 1 FOR UPDATE OF m SKIP LOCKED`);
    const message = result.rows[0];
    if (!message) return false;
    await capture(message);
    await client.query('UPDATE account_mail SET captured_at=clock_timestamp() WHERE token_id=$1', [message.id]);
    return true;
  });
}

export async function captureReceiptMail(pool: Pool, capture: (receipt: Receipt) => Promise<void>) {
  return transaction(pool, async (client) => {
    const { rows: [receipt] } = await client.query<Receipt>(`SELECT m.id,o.id AS order_id,u.email,e.title,o.total_minor,o.currency
      FROM ticket_outbox m JOIN orders o ON o.id=m.order_id JOIN users u ON u.id=o.buyer_id JOIN events e ON e.id=o.event_id
      WHERE m.delivered_at IS NULL ORDER BY m.created_at,m.id LIMIT 1 FOR UPDATE OF m SKIP LOCKED`);
    if (!receipt) return false;
    await capture(receipt);
    await client.query('UPDATE ticket_outbox SET delivered_at=clock_timestamp() WHERE id=$1', [receipt.id]);
    return true;
  });
}
