-- Può rimanere una vecchia categoria vuota se un precedente avvio del seeder
-- l'ha reinserita. Conserva la riga e archiviala solo se esiste il gruppo nuovo
-- e nessuna prestazione la usa. Nessun intervento su categorie personalizzate.
UPDATE service_categories c
SET active = false, visible = false, archived_at = coalesce(c.archived_at, now())
WHERE (
  (c.name = 'Bagno pelo raso' AND EXISTS (SELECT 1 FROM service_categories WHERE name = 'Bagno pelo corto'))
  OR (c.name = 'Stripping senza bagno' AND EXISTS (SELECT 1 FROM service_categories WHERE name = 'Stripping naturale'))
)
AND NOT EXISTS (SELECT 1 FROM services s WHERE s.category = c.name);
