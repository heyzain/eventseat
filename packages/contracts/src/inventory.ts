export interface GASelection { sectionId: string; tierId: string; quantity: number }
export interface Selection { seatIds: string[]; generalAdmission: GASelection[] }
export type SeatStatus = 'AVAILABLE' | 'HELD' | 'SOLD' | 'BLOCKED';
export interface InventorySeat {
  id: string; sectionId: string; tierId: string; row: string; number: string;
  x: number; y: number; accessible: boolean; status: SeatStatus;
}
export interface InventorySnapshot {
  revision: number; serverTime: string; bookable: boolean; currency: string;
  sections: { id: string; name: string; stand: string; type: 'RESERVED' | 'GENERAL_ADMISSION' }[];
  tiers: { id: string; name: string; color: string; priceMinor: number; available: number | null }[];
  seats: InventorySeat[];
  generalAdmission: (GASelection & { available: number })[];
}
export interface Hold {
  id: string; status: 'ACTIVE' | 'CHECKOUT_PENDING' | 'EXPIRED' | 'RELEASED' | 'CONFIRMED';
  createdAt: string; expiresAt: string; checkoutDeadlineAt: string | null; serverTime: string;
}
