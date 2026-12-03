import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { Membership, Principal } from '../../core/src/access/policy.ts';
import { requireEventAssignment, requireOrganizationPermission } from '../../core/src/access/policy.ts';
import { AccessError, newToken, tokenHash } from '../../core/src/identity/credentials.ts';
import { transaction } from './transaction.ts';

type Query = Pool | PoolClient;
type Role = Membership['role'];
type Permission = 'read' | 'manage' | 'team';

export async function scoped(db: Query, actor: Principal, id: string, permission: Permission) {
  const membership = await db.query<Membership>(
    `SELECT m.member_role AS role, o.verified_status AS "organizationStatus"
       FROM organization_members m JOIN organizations o ON o.id=m.organization_id
       WHERE m.organization_id=$1 AND m.user_id=$2 AND m.status='ACTIVE'`, [id, actor.id],
  );
  requireOrganizationPermission(actor, membership.rows[0] ?? null, permission);
}

export async function lockOrg(client: PoolClient, actor: Principal, id: string, permission: Permission) {
  await scoped(client, actor, id, permission);
  await client.query('SELECT id FROM organizations WHERE id=$1 FOR UPDATE', [id]);
  await scoped(client, actor, id, permission);
}

export async function audit(client: PoolClient, actor: Principal, organization: string, action: string, target: string, details: object = {}) {
  await client.query('INSERT INTO audit_log (actor_id,organization_id,action,target_id,details) VALUES ($1,$2,$3,$4,$5)',
    [actor.id, organization, action, target, details]);
}

export function accessStore(pool: Pool) {
  return {
    async list(actor: Principal) {
      const result = await pool.query(`SELECT o.id,o.name,o.verified_status,m.member_role
        FROM organizations o JOIN organization_members m ON m.organization_id=o.id
        WHERE m.user_id=$1 AND m.status='ACTIVE' ORDER BY o.id LIMIT 100`, [actor.id]);
      return result.rows;
    },
    async create(actor: Principal, name: string) {
      if (!actor.verified) throw new AccessError(403, 'forbidden');
      return transaction(pool, async (client) => {
        const { id } = (await client.query('INSERT INTO organizations (name) VALUES ($1) RETURNING id', [name])).rows[0];
        await client.query("INSERT INTO organization_members (organization_id,user_id,member_role) VALUES ($1,$2,'OWNER')", [id, actor.id]);
        await audit(client, actor, id, 'organization.created', id);
        return { id, name };
      });
    },
    async read(actor: Principal, id: string) {
      const row = (await pool.query(
        `SELECT o.id,o.name,o.verified_status,m.member_role FROM organizations o JOIN organization_members m ON m.organization_id=o.id
        WHERE o.id=$1 AND m.user_id=$2 AND m.status='ACTIVE'`, [id, actor.id],
      )).rows[0];
      if (!row) throw new AccessError(404, 'not_found');
      return row;
    },
    async members(actor: Principal, id: string) {
      const result = await pool.query(`SELECT m.user_id,m.member_role,m.status FROM organization_members m
        WHERE m.organization_id=$1 AND EXISTS (SELECT 1 FROM organization_members a WHERE a.organization_id=$1 AND a.user_id=$2 AND a.status='ACTIVE')
        ORDER BY m.user_id LIMIT 100`, [id, actor.id]);
      if (!result.rows.length) throw new AccessError(404, 'not_found');
      return result.rows;
    },
    async events(actor: Principal, id: string) {
      return transaction(pool, async (client) => {
        await lockOrg(client, actor, id, 'read');
        return (await client.query('SELECT id,title,status FROM events WHERE organization_id=$1 ORDER BY id LIMIT 100', [id])).rows;
      });
    },
    async event(actor: Principal, id: string, target: string) {
      return transaction(pool, async (client) => {
        await lockOrg(client, actor, id, 'read');
        const row = (await client.query('SELECT id,title,status FROM events WHERE organization_id=$1 AND id=$2', [id, target])).rows[0];
        if (!row) throw new AccessError(404, 'not_found');
        return row;
      });
    },
    async audit(actor: Principal, id: string) {
      return transaction(pool, async (client) => {
        await lockOrg(client, actor, id, 'manage');
        return (await client.query('SELECT id,occurred_at,actor_id,action,target_id,details FROM audit_log WHERE organization_id=$1 ORDER BY id DESC LIMIT 100', [id])).rows;
      });
    },
    async changeMember(actor: Principal, id: string, target: string, role: Role | 'REVOKED') {
      await transaction(pool, async (client) => {
        await lockOrg(client, actor, id, 'team');
        const member = (await client.query("SELECT member_role FROM organization_members WHERE organization_id=$1 AND user_id=$2 AND status='ACTIVE'", [id, target])).rows[0];
        if (!member) throw new AccessError(404, 'not_found');
        if (member.member_role === 'OWNER' && role !== 'OWNER') {
          const others = await client.query("SELECT 1 FROM organization_members WHERE organization_id=$1 AND user_id<>$2 AND member_role='OWNER' AND status='ACTIVE' LIMIT 1", [id, target]);
          if (!others.rowCount) throw new AccessError(409, 'owner_required');
        }
        await client.query(`UPDATE organization_members SET member_role=CASE WHEN $3='REVOKED' THEN member_role ELSE $3::member_role END,
          status=CASE WHEN $3='REVOKED' THEN 'REVOKED'::access_status ELSE 'ACTIVE'::access_status END WHERE organization_id=$1 AND user_id=$2`, [id, target, role]);
        if (role === 'REVOKED') {
          await client.query(`UPDATE organization_invites SET revoked_at=clock_timestamp()
            WHERE organization_id=$1 AND email=(SELECT email FROM users WHERE id=$2) AND accepted_at IS NULL AND revoked_at IS NULL`, [id, target]);
        }
        await audit(client, actor, id, 'membership.changed', target, { from: member.member_role, to: role });
      });
    },
    async invite(actor: Principal, id: string, email: string, role: Exclude<Role, 'OWNER'>) {
      return transaction(pool, async (client) => {
        await lockOrg(client, actor, id, 'team');
        await client.query('UPDATE organization_invites SET revoked_at=clock_timestamp() WHERE organization_id=$1 AND email=$2 AND accepted_at IS NULL AND revoked_at IS NULL', [id, email]);
        const member = await client.query(`SELECT 1 FROM organization_members m JOIN users u ON m.user_id=u.id
          WHERE m.organization_id=$1 AND u.email=$2 AND m.status='ACTIVE'`, [id, email]);
        if (member.rowCount) throw new AccessError(409, 'already_member');
        const invite = randomUUID();
        const token = newToken();
        await client.query(`INSERT INTO organization_invites(id,organization_id,invited_by,email,role,token_hash,expires_at)
            VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp()+interval '24 hours')`, [invite, id, actor.id, email, role, tokenHash(token)]);
        await audit(client, actor, id, 'membership.invited', invite, { role });
        return { id: invite, token };
      });
    },
    async acceptInvite(actor: Principal, token: string) {
      if (!actor.verified) throw new AccessError(403, 'forbidden');
      await transaction(pool, async (client) => {
        const hash = tokenHash(token);
        const candidate = (await client.query('SELECT organization_id FROM organization_invites WHERE token_hash=$1 AND email=$2', [hash, actor.email])).rows[0];
        if (!candidate) throw new AccessError(404, 'not_found');
        const id = candidate.organization_id;
        const org = (await client.query('SELECT verified_status FROM organizations WHERE id=$1 FOR UPDATE', [id])).rows[0];
        if (!org || org.verified_status === 'SUSPENDED') throw new AccessError(404, 'not_found');
        const invite = (await client.query(`UPDATE organization_invites SET accepted_at=clock_timestamp()
           WHERE token_hash=$1 AND email=$2 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>clock_timestamp()
           AND EXISTS (SELECT 1 FROM organization_members m JOIN users u ON u.id=m.user_id
             WHERE m.organization_id=organization_invites.organization_id AND m.user_id=organization_invites.invited_by
               AND m.status='ACTIVE' AND m.member_role='OWNER' AND u.status='ACTIVE')
           RETURNING role`, [hash, actor.email])).rows[0];
        if (!invite) throw new AccessError(404, 'not_found');
        const added = await client.query(`INSERT INTO organization_members (organization_id,user_id,member_role) VALUES ($1,$2,$3)
          ON CONFLICT (organization_id,user_id) DO UPDATE SET member_role=excluded.member_role,status='ACTIVE' WHERE organization_members.status='REVOKED'`, [id, actor.id, invite.role]);
        if (added.rowCount) await audit(client, actor, id, 'membership.accepted', actor.id, { role: invite.role });
      });
    },
    async gate(actor: Principal, event: string) {
      const row = (await pool.query(`SELECT a.event_id AS "eventId", a.status FROM event_staff_assignments a
        JOIN events e ON e.id=a.event_id JOIN organizations o ON o.id=e.organization_id
        WHERE a.event_id=$1 AND a.user_id=$2 AND o.verified_status='APPROVED'`, [event, actor.id])).rows[0];
      requireEventAssignment(actor, event, row ?? null);
    },
    async assignStaff(actor: Principal, event: string, target: string, status: 'ACTIVE' | 'REVOKED') {
      await transaction(pool, async (client) => {
        const row = (await client.query(`SELECT e.organization_id FROM events e JOIN organization_members m ON m.organization_id=e.organization_id
          WHERE e.id=$1 AND m.user_id=$2 AND m.status='ACTIVE'`, [event, actor.id])).rows[0];
        if (!row) throw new AccessError(404, 'not_found');
        const locked = await client.query('SELECT id FROM events WHERE id=$1 AND organization_id=$2 FOR UPDATE', [event, row.organization_id]);
        if (!locked.rowCount) throw new AccessError(404, 'not_found');
        await lockOrg(client, actor, row.organization_id, 'manage');
        const changed = status === 'ACTIVE'
          ? await client.query(`INSERT INTO event_staff_assignments (event_id,user_id,status)
            SELECT $1,id,'ACTIVE' FROM users WHERE id=$2 AND status='ACTIVE' AND email_verified_at IS NOT NULL
            ON CONFLICT (event_id,user_id) DO UPDATE SET status='ACTIVE'`, [event, target])
          : await client.query("UPDATE event_staff_assignments SET status='REVOKED' WHERE event_id=$1 AND user_id=$2", [event, target]);
        if (!changed.rowCount) throw new AccessError(404, 'not_found');
        await audit(client, actor, row.organization_id, 'staff.assignment_changed', event, { userId: target, status });
      });
    },
  };
}
