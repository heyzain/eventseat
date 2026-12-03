import { AccessError } from '../identity/credentials.ts';

export interface Principal { id: string; email: string; verified: boolean; displayName?: string | null }
export interface Membership {
  role: 'OWNER' | 'ADMIN' | 'MEMBER';
  organizationStatus: 'PENDING' | 'APPROVED' | 'SUSPENDED';
}
export interface Assignment { eventId: string; status: 'ACTIVE' | 'REVOKED' }

export function requirePrincipal(principal: Principal | null): Principal {
  if (!principal) throw new AccessError(401, 'authentication_required');
  return principal;
}

export function requireOrganizationPermission(
  principal: Principal | null, membership: Membership | null, permission: 'read' | 'manage' | 'team',
) {
  const actor = requirePrincipal(principal);
  if (!membership) throw new AccessError(404, 'not_found');
  if (!actor.verified || (permission !== 'read' && membership.organizationStatus === 'SUSPENDED') ||
      (permission === 'manage' && membership.role === 'MEMBER') ||
      (permission === 'team' && membership.role !== 'OWNER')) {
    throw new AccessError(403, 'forbidden');
  }
}

export function requireEventAssignment(principal: Principal | null, eventId: string, assignment: Assignment | null) {
  const actor = requirePrincipal(principal);
  if (!assignment || assignment.eventId !== eventId || assignment.status !== 'ACTIVE') {
    throw new AccessError(404, 'not_found');
  }
  if (!actor.verified) throw new AccessError(403, 'forbidden');
}
