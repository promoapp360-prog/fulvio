-- Fasi sequenziali all'interno di un singolo appuntamento.
CREATE TABLE IF NOT EXISTS appointment_work_steps (
  id serial PRIMARY KEY,
  appointment_id integer NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  sort_order integer NOT NULL,
  service_id integer NOT NULL REFERENCES services(id),
  operator_id integer REFERENCES operators(id) ON DELETE SET NULL,
  resource_id integer REFERENCES resources(id) ON DELETE SET NULL,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  duration_min integer NOT NULL CHECK (duration_min >= 5 AND duration_min <= 600),
  price_cents integer CHECK (price_cents IS NULL OR price_cents >= 0),
  service_name_snapshot varchar(160) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT appointment_work_steps_time_check CHECK (end_at > start_at),
  CONSTRAINT appointment_work_steps_order_unique UNIQUE (appointment_id, sort_order),
  CONSTRAINT appointment_work_steps_assignment_check CHECK (operator_id IS NOT NULL OR resource_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS appointment_work_steps_operator_time_idx
  ON appointment_work_steps (operator_id, start_at, end_at);
CREATE INDEX IF NOT EXISTS appointment_work_steps_resource_time_idx
  ON appointment_work_steps (resource_id, start_at, end_at);

-- Note operative e blocchi creati dal planning, senza confonderli con ferie/assenze.
CREATE TABLE IF NOT EXISTS agenda_entries (
  id serial PRIMARY KEY,
  kind varchar(16) NOT NULL CHECK (kind IN ('nota', 'blocco')),
  title varchar(120) NOT NULL,
  notes text,
  operator_id integer REFERENCES operators(id) ON DELETE CASCADE,
  resource_id integer REFERENCES resources(id) ON DELETE CASCADE,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  blocks_availability boolean NOT NULL DEFAULT false,
  created_by integer REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agenda_entries_time_check CHECK (end_at > start_at)
);
CREATE INDEX IF NOT EXISTS agenda_entries_time_idx ON agenda_entries (start_at, end_at);
CREATE INDEX IF NOT EXISTS agenda_entries_operator_time_idx ON agenda_entries (operator_id, start_at, end_at);
CREATE INDEX IF NOT EXISTS agenda_entries_resource_time_idx ON agenda_entries (resource_id, start_at, end_at);

-- Orari pianificati ed effettivi della pensione, mantenendo intatte le date/stati esistenti.
ALTER TABLE boarding_requests
  ADD COLUMN IF NOT EXISTS planned_check_in_at timestamptz,
  ADD COLUMN IF NOT EXISTS planned_check_out_at timestamptz,
  ADD COLUMN IF NOT EXISTS actual_check_in_at timestamptz,
  ADD COLUMN IF NOT EXISTS actual_check_out_at timestamptz,
  ADD COLUMN IF NOT EXISTS feeding_notes text;
