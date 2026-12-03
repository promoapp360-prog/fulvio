-- Richieste particolari indicate dal cliente nella richiesta di prenotazione (es. sottopelo, parassiti).
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS special_requests jsonb NOT NULL DEFAULT '[]'::jsonb;
