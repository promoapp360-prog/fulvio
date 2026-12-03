-- Correzione editoriale richiesta dal titolare. Non modifica prezzi, durate,
-- identificativi, slug (usati dalle regole di prenotazione) o testi personalizzati.
UPDATE service_categories SET name = 'Bagno pelo corto'
WHERE name = 'Bagno pelo raso'
  AND NOT EXISTS (SELECT 1 FROM service_categories WHERE name = 'Bagno pelo corto');
UPDATE services SET category = 'Bagno pelo corto'
WHERE category = 'Bagno pelo raso'
  AND EXISTS (SELECT 1 FROM service_categories WHERE name = 'Bagno pelo corto');
UPDATE services SET name = 'Bagno cani — pelo corto'
WHERE name = 'Bagno cani — pelo raso' AND slug = 'fnt-2025-bagno-pelo-raso';

UPDATE service_categories SET name = 'Stripping naturale'
WHERE name = 'Stripping senza bagno'
  AND NOT EXISTS (SELECT 1 FROM service_categories WHERE name = 'Stripping naturale');
UPDATE services SET category = 'Stripping naturale'
WHERE category = 'Stripping senza bagno'
  AND EXISTS (SELECT 1 FROM service_categories WHERE name = 'Stripping naturale');
UPDATE services SET name = 'Stripping naturale'
WHERE name = 'Stripping senza bagno' AND slug IN ('stripping-naturale', 'fnt-2025-stripping');
