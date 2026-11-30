-- Rimuove i vincoli automatici originari; resta il vincolo esplicito ON DELETE SET NULL.
ALTER TABLE agenda_entries
  DROP CONSTRAINT IF EXISTS agenda_entries_operator_id_fkey,
  DROP CONSTRAINT IF EXISTS agenda_entries_resource_id_fkey;
