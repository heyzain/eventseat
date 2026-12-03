export interface Filters { q: string; city: string; category: string; date: string; page: number }
export interface PublicEvent {
  id: string; title: string; category: string; venue: string; city: string;
  timezone: string; startsAt: string; endsAt: string; currency: string; status: string;
  priceMinor: number; maxPriceMinor: number; description?: string;
}

export const categories = ['Live Music', 'Cricket', 'Theatre', 'Festivals', 'Sports', 'Other'] as const;
export const pageSize = 12;

export function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '0001-01-01') return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function discoveryFilters(params: Pick<URLSearchParams, 'get'>): Filters {
  const text = (key: string, length: number) => (params.get(key) ?? '').replaceAll('\0', '').trim().slice(0, length);
  const date = text('date', 24);
  const page = text('page', 8);
  return {
    q: text('q', 100),
    city: text('city', 80),
    category: text('category', 80),
    date: validDate(date) ? date : '',
    page: /^[1-9]\d{0,3}$/.test(page) ? Math.min(1000, Number(page)) : 1,
  };
}
