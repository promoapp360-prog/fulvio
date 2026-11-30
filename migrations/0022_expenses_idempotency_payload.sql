-- Allinea in modo additivo la tabella spese preesistente senza riscrivere gli importi.
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS payload_hash varchar(64);
UPDATE expenses SET payload_hash = repeat('0', 64) WHERE payload_hash IS NULL;
ALTER TABLE expenses ALTER COLUMN payload_hash SET NOT NULL;
