export interface WalletTicket {
  id: string;
  eventId: string;
  title: string;
  venue: string;
  startsAt: string;
  timezone: string;
  section: string;
  tier: string;
  row: string | null;
  seat: string | null;
  status: 'ACTIVE' | 'REFUNDED' | 'VOID' | 'CHECKED_IN';
  canTransfer: boolean;
  past: boolean;
  pendingTransfer: string | null;
}

export interface Wallet {
  tickets: WalletTicket[];
  incoming: { id: string; title: string; expiresAt: string }[];
  receipts: { id: string; title: string; purchasedAt: string; totalMinor: number; currency: string }[];
}
