-- Additive finance fields: existing orders, payments and stock history are preserved.
ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS service_id integer REFERENCES services(id),
  ADD COLUMN IF NOT EXISTS item_type varchar(12) NOT NULL DEFAULT 'product',
  ADD COLUMN IF NOT EXISTS category varchar(80),
  ADD COLUMN IF NOT EXISTS line_discount_cents integer NOT NULL DEFAULT 0;

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS admin_sale_key uuid;

CREATE UNIQUE INDEX IF NOT EXISTS orders_admin_sale_key_unique
  ON orders (admin_sale_key) WHERE admin_sale_key IS NOT NULL;

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS request_key uuid,
  ADD COLUMN IF NOT EXISTS receipt_storage_key varchar(255),
  ADD COLUMN IF NOT EXISTS receipt_mime varchar(80),
  ADD COLUMN IF NOT EXISTS receipt_file_name varchar(255),
  ADD COLUMN IF NOT EXISTS receipt_uploaded_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS payments_request_key_unique
  ON payments (request_key) WHERE request_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS payments_paid_at_status_idx
  ON payments (paid_at, status);
CREATE INDEX IF NOT EXISTS payments_boarding_status_idx
  ON payments (boarding_id, status);
CREATE INDEX IF NOT EXISTS order_items_order_category_idx
  ON order_items (order_id, category);
