import type { GASelection, Selection } from '../../../contracts/src/inventory.ts';
import { AccessError } from '../identity/credentials.ts';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function reservationKey(value: unknown) {
  if (typeof value !== 'string' || !uuid.test(value)) throw new AccessError(400, 'invalid_idempotency_key');
  return value.toLowerCase();
}

export function parseSelection(input: unknown): Selection {
  if (!input || typeof input !== 'object') throw new AccessError(400, 'invalid_selection');
  const { seatIds, generalAdmission } = input as Record<string, unknown>;
  if (!Array.isArray(seatIds) || !Array.isArray(generalAdmission) || seatIds.length + generalAdmission.length > 6) {
    throw new AccessError(400, 'invalid_selection');
  }
  const invalid = () => new AccessError(400, 'invalid_selection');
  const id = (value: unknown) => {
    if (typeof value !== 'string' || !uuid.test(value)) throw invalid();
    return value.toLowerCase();
  };
  const seats = seatIds.map(id).sort();
  const ga = generalAdmission.map((value: unknown): GASelection => {
    if (!value || typeof value !== 'object') throw invalid();
    const { sectionId, tierId, quantity } = value as Record<string, unknown>;
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > 6) throw invalid();
    return { sectionId: id(sectionId), tierId: id(tierId), quantity };
  }).sort((a, b) => (a.sectionId + a.tierId).localeCompare(b.sectionId + b.tierId));
  const units = seats.length + ga.reduce((sum, item) => sum + item.quantity, 0);
  if (!units || units > 6 || new Set(seats).size !== seats.length ||
    new Set(ga.map(({ sectionId, tierId }) => sectionId + tierId)).size !== ga.length) throw invalid();
  return { seatIds: seats, generalAdmission: ga };
}
