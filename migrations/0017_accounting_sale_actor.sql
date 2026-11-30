-- Add actor ownership for idempotent admin sales without changing existing orders.
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS admin_sale_actor_id integer REFERENCES users(id);

DROP INDEX IF EXISTS orders_admin_sale_key_unique;
CREATE UNIQUE INDEX IF NOT EXISTS orders_admin_sale_key_unique
  ON orders (admin_sale_key);
