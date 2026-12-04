export interface CheckoutPrice {
  currency: string;
  subtotalMinor: number;
  discountMinor: number;
  feesMinor: number;
  taxMinor: number;
  totalMinor: number;
}

export interface CheckoutLine {
  id: string;
  section: string;
  tier: string;
  row: string | null;
  seat: string | null;
  quantity: number;
}

export interface CheckoutQuote {
  tickets: CheckoutLine[];
  price: CheckoutPrice;
  quoteKey: string;
  promoCode: string | null;
  deadlineAt: string;
  serverTime: string;
}

export interface CheckoutOrder {
  tickets: CheckoutLine[];
  id: string;
  price: CheckoutPrice;
  status: 'PENDING' | 'PAID' | 'FAILED' | 'EXPIRED';
  deadlineAt: string;
  serverTime: string;
  paymentUrl: string | null;
}
