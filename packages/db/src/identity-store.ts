import type { Pool, PoolClient } from 'pg';
import type { Account, AccountMail, IdentityStore } from '../../core/src/identity/service.ts';
import { transaction } from './transaction.ts';

async function queue(client: PoolClient, user: string, token: AccountMail) {
  await client.query(
    'INSERT INTO account_tokens (id, token_hash, user_id, purpose, expires_at) VALUES ($1,$2,$3,$4,$5)',
    [token.id, token.hash, user, token.purpose, token.expires],
  );
  await client.query('INSERT INTO account_mail (token_id) VALUES ($1)', [token.id]);
}

export function identityStore(pool: Pool): IdentityStore {
  return {
    async find(email) {
      return (await pool.query<Account>(
        'SELECT id, password_hash AS "passwordHash", email_verified_at IS NOT NULL AS verified FROM users WHERE email=$1 AND status=\'ACTIVE\'',
        [email],
      )).rows[0];
    },
    async register(email, password, token) {
      await transaction(pool, async (client) => {
        const result = await client.query(
          'INSERT INTO users (email,password_hash) VALUES ($1,$2) ON CONFLICT (email) DO NOTHING RETURNING id', [email, password],
        );
        if (result.rows[0]) await queue(client, result.rows[0].id, token);
      });
    },
    async queueMail(user, token) {
      await transaction(pool, async (client) => {
        const locked = await client.query("SELECT email_verified_at IS NOT NULL AS verified FROM users WHERE id=$1 AND status='ACTIVE' FOR UPDATE", [user]);
        const account = locked.rows[0];
        if (!account || account.verified !== (token.purpose === 'reset')) return;
        if (token.purpose === 'verify') {
          await client.query("UPDATE account_tokens SET consumed_at=clock_timestamp() WHERE user_id=$1 AND purpose='verify' AND consumed_at IS NULL", [user]);
        }
        await queue(client, user, token);
      });
    },
    async consume(hash, purpose, password) {
      return transaction(pool, async (client) => {
        const token = await client.query('SELECT user_id FROM account_tokens WHERE token_hash=$1 AND purpose=$2', [hash, purpose]);
        const user = token.rows[0]?.user_id;
        if (!user) return false;
        const owner = await client.query("SELECT id FROM users WHERE id=$1 AND status='ACTIVE' FOR UPDATE", [user]);
        if (!owner.rowCount) return false;
        const claim = await client.query(
          'UPDATE account_tokens SET consumed_at=clock_timestamp() WHERE token_hash=$1 AND purpose=$2 AND consumed_at IS NULL AND expires_at>clock_timestamp()',
          [hash, purpose],
        );
        if (!claim.rowCount) return false;
        if (purpose === 'verify') {
          await client.query('UPDATE users SET email_verified_at=coalesce(email_verified_at,clock_timestamp()) WHERE id=$1', [user]);
        } else {
          if (!password) throw new Error('Password hash required');
          await client.query('UPDATE users SET password_hash=$2 WHERE id=$1', [user, password]);
          await client.query('DELETE FROM account_sessions WHERE user_id=$1', [user]);
          await client.query("UPDATE account_tokens SET consumed_at=clock_timestamp() WHERE user_id=$1 AND purpose='reset' AND consumed_at IS NULL", [user]);
        }
        return true;
      });
    },
    async createSession(user, password, hash, expires, previous) {
      return transaction(pool, async (client) => {
        const active = await client.query(
          "SELECT id FROM users WHERE id=$1 AND password_hash=$2 AND email_verified_at IS NOT NULL AND status='ACTIVE' FOR UPDATE",
          [user, password],
        );
        if (!active.rowCount) return false;
        if (previous) await client.query('DELETE FROM account_sessions WHERE token_hash=$1', [previous]);
        await client.query('INSERT INTO account_sessions (token_hash,user_id,expires_at) VALUES ($1,$2,$3)', [hash, user, expires]);
        return true;
      });
    },
    async findSession(hash) {
      const result = await pool.query(
        "SELECT u.id, u.email, u.display_name AS \"displayName\", u.email_verified_at IS NOT NULL AS verified FROM users u JOIN account_sessions s ON s.user_id=u.id WHERE s.token_hash=$1 AND s.expires_at>clock_timestamp() AND u.status='ACTIVE'",
        [hash],
      );
      return result.rows[0] ?? null;
    },
    async updateProfile(hash, name) {
      return transaction(pool, async (client) => {
        const user = (await client.query('SELECT user_id FROM account_sessions WHERE token_hash=$1', [hash])).rows[0];
        if (!user) return false;
        await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [user.user_id]);
        const result = await client.query(`UPDATE users u SET display_name=$2
          WHERE u.id=$3 AND u.status='ACTIVE' AND EXISTS (SELECT 1 FROM account_sessions s
            WHERE s.user_id=u.id AND s.token_hash=$1 AND s.expires_at>clock_timestamp())`, [hash, name, user.user_id]);
        return Boolean(result.rowCount);
      });
    },
    async deleteSession(hash) {
      await pool.query('DELETE FROM account_sessions WHERE token_hash=$1', [hash]);
    },
  };
}
