import { categories, validDate } from '../../../contracts/src/discovery.ts';
import type { EventDraft, Layout, Section } from '../../../contracts/src/publishing.ts';
import { AccessError } from '../identity/credentials.ts';

function invalid(name: string): never { throw new AccessError(400, name); }

export function fields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid('invalid_input');
  return value as Record<string, unknown>;
}

export function textField(value: unknown, max: number, error: string) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0') ||
      /[\uD800-\uDFFF]/u.test(value)) return invalid(error);
  return value.trim();
}

function integer(value: unknown, min: number, max: number, error: string) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) return invalid(error);
  return value;
}

function collection(value: unknown, max: number, error: string): unknown[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > max) return invalid(error);
  return value;
}

function distinct(values: string[], error: string) {
  if (new Set(values.map((value) => value.toLowerCase())).size !== values.length) invalid(error);
}

export function parseVenue(value: unknown) {
  const input = fields(value);
  const timezone = textField(input.timezone, 80, 'invalid_timezone');
  if (!/^[A-Za-z0-9_+\-/]+$/.test(timezone) || (timezone !== 'UTC' && !timezone.includes('/'))) return invalid('invalid_timezone');
  try { new Intl.DateTimeFormat('en', { timeZone: timezone }); } catch { return invalid('invalid_timezone'); }
  return { name: textField(input.name, 120, 'invalid_venue_name'), city: textField(input.city, 80, 'invalid_city'), timezone };
}

export function parseLayout(value: unknown): Layout {
  const sections = collection(fields(value).sections, 80, 'invalid_sections').map((raw): Section => {
    const section = fields(raw);
    const name = textField(section.name, 80, 'invalid_section_name');
    const stand = section.stand === undefined || section.stand === '' ? '' : textField(section.stand, 80, 'invalid_stand');
    if (section.type === 'GENERAL_ADMISSION') {
      return { name, stand, type: section.type, capacity: integer(section.capacity, 1, 100000, 'invalid_ga_capacity') };
    }
    if (section.type !== 'RESERVED') return invalid('invalid_section_type');
    const seats = collection(section.seats, 10000, 'invalid_seats').map((rawSeat) => {
      const seat = fields(rawSeat);
      if (typeof seat.accessible !== 'boolean') return invalid('invalid_accessibility_flag');
      return {
        row: textField(seat.row, 24, 'invalid_row'), number: textField(seat.number, 24, 'invalid_seat_number'),
        x: integer(seat.x, 0, 10000, 'invalid_coordinates'), y: integer(seat.y, 0, 10000, 'invalid_coordinates'), accessible: seat.accessible,
      };
    });
    distinct(seats.map((seat) => JSON.stringify([seat.row, seat.number])), 'duplicate_seat');
    distinct(seats.map((seat) => seat.x + ':' + seat.y), 'duplicate_seat_position');
    return { name, stand, type: 'RESERVED', seats };
  });
  distinct(sections.map((section) => section.name), 'duplicate_section');
  if (sections.reduce((total, section) => total + (section.type === 'RESERVED' ? section.seats.length : 0), 0) > 10000) invalid('too_many_seats');
  return { sections };
}

const idPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

function id(value: unknown) {
  if (typeof value !== 'string' || !idPattern.test(value)) return invalid('invalid_resource_id');
  return value.toLowerCase();
}

function dateTime(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.test(value)
      || !validDate(value.slice(0, 10)) || !Number.isFinite(Date.parse(value))) return invalid('invalid_schedule');
  return new Date(value).toISOString();
}

export function parseEvent(value: unknown): EventDraft {
  const input = fields(value);
  const currency = textField(input.currency, 3, 'invalid_currency');
  if (!/^[A-Z]{3}$/.test(currency) || !Intl.supportedValuesOf('currency').includes(currency)) invalid('invalid_currency');
  const category = textField(input.category, 80, 'invalid_category');
  if (!categories.some((item) => item === category)) invalid('invalid_category');
  const saleStartsAt = dateTime(input.saleStartsAt);
  const saleEndsAt = dateTime(input.saleEndsAt);
  const eventStartsAt = dateTime(input.eventStartsAt);
  const eventEndsAt = dateTime(input.eventEndsAt);
  if (!(saleStartsAt < saleEndsAt && saleEndsAt <= eventStartsAt && eventStartsAt < eventEndsAt)) invalid('invalid_schedule');
  const tiers = collection(input.tiers, 40, 'invalid_tiers').map((raw) => {
    const tier = fields(raw);
    const colorHex = textField(tier.colorHex, 7, 'invalid_tier_color');
    if (!/^#[0-9A-Fa-f]{6}$/.test(colorHex)) invalid('invalid_tier_color');
    return {
      name: textField(tier.name, 80, 'invalid_tier_name'), colorHex,
      priceMinor: integer(tier.priceMinor, 0, 2000000000, 'invalid_price'),
      salesLimit: tier.salesLimit == null ? null : integer(tier.salesLimit, 1, 100000, 'invalid_tier_limit'),
    };
  });
  distinct(tiers.map((tier) => tier.name), 'duplicate_tier');
  const sections = collection(input.sections, 80, 'invalid_section_pricing').map((raw) => {
    const entry = fields(raw);
    const tier = textField(entry.tier, 80, 'invalid_tier_reference');
    if (!tiers.some((item) => item.name === tier)) invalid('invalid_tier_reference');
    return { name: textField(entry.name, 80, 'invalid_section_name'), tier };
  });
  distinct(sections.map((section) => section.name), 'duplicate_section');
  if (tiers.some((tier) => !sections.some((section) => section.tier === tier.name))) invalid('unused_tier');
  return {
    venueId: id(input.venueId), versionId: id(input.versionId),
    title: textField(input.title, 150, 'invalid_event_title'),
    description: textField(input.description, 5000, 'invalid_description'),
    category, currency, saleStartsAt, saleEndsAt, eventStartsAt, eventEndsAt, tiers, sections, featured: input.featured === true,
  };
}

export function buildInventory(layout: Layout, draft: EventDraft) {
  const bySection = new Map(draft.sections.map((entry) => [entry.name, entry.tier]));
  if (bySection.size !== layout.sections.length) invalid('missing_section_pricing');
  return layout.sections.map((section) => {
    const tier = bySection.get(section.name);
    if (!tier) return invalid('missing_section_pricing');
    return { section, tier };
  });
}

export function saleStatus(status: string, dates: { saleStarts: number; saleEnds: number; eventEnds: number }, now: number, available: boolean) {
  if (status === 'CANCELED' || status === 'POSTPONED' || status === 'DRAFT') return status;
  if (now >= dates.eventEnds || status === 'COMPLETED') return 'COMPLETED';
  if (now >= dates.saleEnds || status === 'SALES_CLOSED') return 'SALES_CLOSED';
  if (status === 'SALES_PAUSED') return status;
  if (now < dates.saleStarts) return 'COMING_SOON';
  return available ? 'ON_SALE' : 'SOLD_OUT';
}
