-- Keep Stripe PaymentIntent IDs for mapping refunds to the original cash entry.
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS provider_intent_ref varchar(255);

CREATE UNIQUE INDEX IF NOT EXISTS payments_provider_intent_ref_uq
  ON payments (provider, provider_intent_ref)
  WHERE provider_intent_ref IS NOT NULL AND kind <> 'rimborso';
