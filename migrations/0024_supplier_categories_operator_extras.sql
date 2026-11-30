ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS category varchar(80);
ALTER TABLE operator_cost_profiles ADD COLUMN IF NOT EXISTS extra_cents integer
  CHECK (extra_cents IS NULL OR extra_cents >= 0);
