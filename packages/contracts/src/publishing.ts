export interface Seat { row: string; number: string; x: number; y: number; accessible: boolean }
export type Section = { name: string; stand: string; type: 'RESERVED'; seats: Seat[] }
  | { name: string; stand: string; type: 'GENERAL_ADMISSION'; capacity: number };
export interface Layout { sections: Section[] }
export interface Tier { name: string; colorHex: string; priceMinor: number; salesLimit: number | null }
export interface EventDraft {
  venueId: string; versionId: string; title: string; description: string; category: string; currency: string;
  saleStartsAt: string; saleEndsAt: string; eventStartsAt: string; eventEndsAt: string; featured: boolean;
  tiers: Tier[]; sections: { name: string; tier: string }[];
}
