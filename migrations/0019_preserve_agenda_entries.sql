-- Mantiene note e blocchi anche se un operatore o una risorsa viene rimossa.
ALTER TABLE agenda_entries
  DROP CONSTRAINT IF EXISTS agenda_entries_operator_id_operators_id_fk,
  DROP CONSTRAINT IF EXISTS agenda_entries_resource_id_resources_id_fk;

ALTER TABLE agenda_entries
  ADD CONSTRAINT agenda_entries_operator_id_operators_id_fk
    FOREIGN KEY (operator_id) REFERENCES operators(id) ON DELETE SET NULL,
  ADD CONSTRAINT agenda_entries_resource_id_resources_id_fk
    FOREIGN KEY (resource_id) REFERENCES resources(id) ON DELETE SET NULL;
