ALTER TABLE reservations ADD UNIQUE (id,event_id,buyer_id);
ALTER TABLE reservation_items ADD UNIQUE (id,reservation_id);

CREATE TABLE promo_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events(id),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{1,32}$'),
  discount_bps integer NOT NULL CHECK (discount_bps BETWEEN 1 AND 10000),
  usage_limit integer NOT NULL CHECK (usage_limit > 0),
  per_buyer_limit integer NOT NULL CHECK (per_buyer_limit BETWEEN 1 AND usage_limit),
  active boolean NOT NULL DEFAULT true,
  ends_at timestamptz,
  reserved_count integer NOT NULL DEFAULT 0 CHECK (reserved_count >= 0),
  redeemed_count integer NOT NULL DEFAULT 0 CHECK (redeemed_count >= 0),
  CHECK (reserved_count::bigint + redeemed_count <= usage_limit),
  UNIQUE (event_id,code),
  UNIQUE (id,event_id)
);

CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id uuid NOT NULL UNIQUE,
  event_id uuid NOT NULL,
  buyer_id uuid NOT NULL,
  request_key uuid NOT NULL,
  request_fingerprint text NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  subtotal_minor bigint NOT NULL CHECK (subtotal_minor >= 0),
  discount_minor bigint NOT NULL CHECK (discount_minor BETWEEN 0 AND subtotal_minor),
  fees_minor bigint NOT NULL CHECK (fees_minor >= 0),
  tax_minor bigint NOT NULL CHECK (tax_minor >= 0),
  total_minor bigint NOT NULL CHECK (total_minor = subtotal_minor-discount_minor+fees_minor+tax_minor),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PAID','FAILED','EXPIRED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (reservation_id,event_id,buyer_id) REFERENCES reservations(id,event_id,buyer_id),
  UNIQUE (buyer_id,request_key),
  UNIQUE (id,reservation_id),
  UNIQUE (id,event_id,buyer_id)
);

CREATE TABLE order_items (
  order_id uuid NOT NULL,
  reservation_id uuid NOT NULL,
  reservation_item_id uuid NOT NULL UNIQUE,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 6),
  unit_price_minor integer NOT NULL CHECK (unit_price_minor >= 0),
  PRIMARY KEY (order_id,reservation_item_id),
  FOREIGN KEY (order_id,reservation_id) REFERENCES orders(id,reservation_id),
  FOREIGN KEY (reservation_item_id,reservation_id) REFERENCES reservation_items(id,reservation_id)
);

CREATE TABLE promo_redemptions (
  order_id uuid PRIMARY KEY,
  promo_id uuid NOT NULL,
  event_id uuid NOT NULL,
  buyer_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'RESERVED' CHECK (status IN ('RESERVED','REDEEMED','RELEASED')),
  FOREIGN KEY (order_id,event_id,buyer_id) REFERENCES orders(id,event_id,buyer_id),
  FOREIGN KEY (promo_id,event_id) REFERENCES promo_codes(id,event_id)
);
CREATE INDEX promo_redemptions_quota_idx ON promo_redemptions(promo_id,buyer_id) WHERE status IN ('RESERVED','REDEEMED');

GRANT SELECT, INSERT ON orders,order_items,promo_redemptions TO eventseat_api;
GRANT SELECT ON promo_codes,promo_redemptions,orders,order_items TO eventseat_worker;
GRANT SELECT ON promo_codes TO eventseat_api;
GRANT INSERT ON promo_codes TO eventseat_api;
GRANT UPDATE (discount_bps,usage_limit,per_buyer_limit,active,ends_at) ON promo_codes TO eventseat_api;
GRANT UPDATE (reserved_count) ON promo_codes TO eventseat_api,eventseat_worker;
GRANT UPDATE (status) ON promo_redemptions TO eventseat_api,eventseat_worker;
