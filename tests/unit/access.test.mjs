import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requireOrganizationPermission, requireEventAssignment } from '../../packages/core/src/access/policy.ts';

const user = { id: 'a', email: 'a@example.test', verified: true };
const member = { role: 'MEMBER', organizationStatus: 'APPROVED' };
const rejects = (status) => (error) => error.status === status;

test('missing identity, foreign tenant, insufficient role and suspension are denied', () => {
  assert.throws(() => requireOrganizationPermission(null, null, 'read'), rejects(401));
  assert.throws(() => requireOrganizationPermission(user, null, 'read'), rejects(404));
  assert.throws(() => requireOrganizationPermission(user, member, 'manage'), rejects(403));
  assert.throws(() => requireOrganizationPermission(user, { role: 'OWNER', organizationStatus: 'SUSPENDED' }, 'manage'), rejects(403));
  requireOrganizationPermission(user, member, 'read');
});

test('gate access follows active assignment for the exact event', () => {
  assert.throws(() => requireEventAssignment(null, 'a', null), rejects(401));
  assert.throws(() => requireEventAssignment(user, 'b', { eventId: 'a', status: 'ACTIVE' }), rejects(404));
  assert.throws(() => requireEventAssignment(user, 'a', { eventId: 'a', status: 'REVOKED' }), rejects(404));
  requireEventAssignment(user, 'a', { eventId: 'a', status: 'ACTIVE' });
});
