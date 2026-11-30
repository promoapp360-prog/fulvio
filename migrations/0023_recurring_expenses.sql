ALTER TABLE expenses ADD COLUMN IF NOT EXISTS occurrence_key varchar(120);
CREATE UNIQUE INDEX IF NOT EXISTS expenses_occurrence_key_uq
  ON expenses (occurrence_key) WHERE occurrence_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS recurring_expense_templates (
  id serial PRIMARY KEY,
  description varchar(240) NOT NULL,
  category varchar(80) NOT NULL,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  frequency varchar(12) NOT NULL DEFAULT 'mensile' CHECK (frequency IN ('mensile', 'annuale')),
  month_of_year integer CHECK (month_of_year IS NULL OR month_of_year BETWEEN 1 AND 12),
  day_of_month integer NOT NULL DEFAULT 1 CHECK (day_of_month BETWEEN 1 AND 31),
  start_date date NOT NULL,
  end_date date,
  supplier_id integer REFERENCES suppliers(id) ON DELETE SET NULL,
  operator_id integer REFERENCES operators(id) ON DELETE SET NULL,
  notes text,
  active boolean NOT NULL DEFAULT true,
  created_by integer REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date IS NULL OR end_date >= start_date),
  CHECK ((frequency = 'mensile' AND month_of_year IS NULL) OR (frequency = 'annuale' AND month_of_year BETWEEN 1 AND 12))
);
