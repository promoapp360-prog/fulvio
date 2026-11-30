-- Estensioni additive: nessun importo o dato storico viene riscritto.
ALTER TABLE products ADD COLUMN IF NOT EXISTS brand varchar(120);
ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS cost_cents integer;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS unit_cost_cents_snapshot integer;
ALTER TABLE privacy_contacts ADD COLUMN IF NOT EXISTS share_token_hash varchar(64);
ALTER TABLE privacy_contacts ADD COLUMN IF NOT EXISTS share_token_issued_at timestamptz;
ALTER TABLE privacy_contacts ADD COLUMN IF NOT EXISTS share_token_revoked_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS privacy_contacts_share_token_hash_uq
  ON privacy_contacts (share_token_hash) WHERE share_token_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS expenses (
  id serial PRIMARY KEY,
  description varchar(240) NOT NULL,
  category varchar(80) NOT NULL,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  expense_date date NOT NULL,
  due_date date,
  status varchar(16) NOT NULL DEFAULT 'da_pagare' CHECK (status IN ('da_pagare', 'pagata', 'annullata')),
  paid_at date,
  payment_method varchar(30),
  document_number varchar(120),
  attachment_storage_key varchar(255),
  supplier_id integer REFERENCES suppliers(id) ON DELETE SET NULL,
  operator_id integer REFERENCES operators(id) ON DELETE SET NULL,
  source_type varchar(20) NOT NULL DEFAULT 'manual' CHECK (source_type IN ('manual', 'acquisto', 'operatore')),
  notes text,
  request_key uuid NOT NULL UNIQUE,
  payload_hash varchar(64) NOT NULL,
  created_by integer REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS expenses_date_status_idx ON expenses (expense_date, status);
CREATE INDEX IF NOT EXISTS expenses_due_status_idx ON expenses (due_date, status);
CREATE INDEX IF NOT EXISTS expenses_supplier_idx ON expenses (supplier_id);
CREATE INDEX IF NOT EXISTS expenses_operator_idx ON expenses (operator_id);

CREATE TABLE IF NOT EXISTS expense_items (
  id serial PRIMARY KEY,
  expense_id integer NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  product_id integer NOT NULL REFERENCES products(id),
  variant_id integer REFERENCES product_variants(id),
  product_name_snapshot varchar(220) NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_cost_cents integer NOT NULL CHECK (unit_cost_cents >= 0),
  line_total_cents integer NOT NULL CHECK (line_total_cents >= 0)
);

CREATE TABLE IF NOT EXISTS operator_cost_profiles (
  id serial PRIMARY KEY,
  operator_id integer NOT NULL UNIQUE REFERENCES operators(id) ON DELETE CASCADE,
  mode varchar(20) NOT NULL DEFAULT 'non_configurato'
    CHECK (mode IN ('non_configurato', 'fisso', 'orario', 'per_servizio', 'percentuale')),
  fixed_amount_cents integer CHECK (fixed_amount_cents IS NULL OR fixed_amount_cents >= 0),
  hourly_rate_cents integer CHECK (hourly_rate_cents IS NULL OR hourly_rate_cents >= 0),
  percentage_basis_points integer CHECK (percentage_basis_points IS NULL OR percentage_basis_points BETWEEN 0 AND 10000),
  service_rates jsonb NOT NULL DEFAULT '{}'::jsonb,
  calculation_enabled boolean NOT NULL DEFAULT false,
  note text,
  updated_by integer REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
