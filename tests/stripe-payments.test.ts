import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, test } from "node:test";
import { createCheckout, verifyStripeSignature } from "../server/services/payments";

const oldSecret = process.env.STRIPE_SECRET_KEY;
const oldWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
const originalFetch = globalThis.fetch;

after(() => {
  if (oldSecret === undefined) delete process.env.STRIPE_SECRET_KEY;
  else process.env.STRIPE_SECRET_KEY = oldSecret;
  if (oldWebhookSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
  else process.env.STRIPE_WEBHOOK_SECRET = oldWebhookSecret;
  globalThis.fetch = originalFetch;
});

test("Checkout sends the requested amount and metadata through a mocked Stripe request", async () => {
  process.env.STRIPE_SECRET_KEY = "sk_test_synthetic_only";
  let requestBody = "";
  let requestAuthorization = "";
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    requestBody = String(init?.body || "");
    requestAuthorization = new Headers(init?.headers).get("authorization") || "";
    return new Response(JSON.stringify({ id: "cs_test_synthetic", url: "https://checkout.stripe.invalid/session" }), {
      status: 200, headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  const session = await createCheckout({
    amountCents: 1250, description: "Test acconto", email: "synthetic@example.invalid",
    successUrl: "https://dogs-planet.invalid/success", cancelUrl: "https://dogs-planet.invalid/cancel",
    metadata: { appointmentId: "42", kind: "acconto" },
  });

  const sent = new URLSearchParams(requestBody);
  assert.deepEqual(session, { id: "cs_test_synthetic", url: "https://checkout.stripe.invalid/session" });
  assert.equal(requestAuthorization, "Bearer sk_test_synthetic_only");
  assert.equal(sent.get("mode"), "payment");
  assert.equal(sent.get("line_items[0][price_data][unit_amount]"), "1250");
  assert.equal(sent.get("metadata[appointmentId]"), "42");
  assert.equal(sent.get("payment_intent_data[metadata][kind]"), "acconto");
});

test("Stripe webhook signature accepts only the signed synthetic body", () => {
  const secret = "whsec_synthetic_only";
  process.env.STRIPE_WEBHOOK_SECRET = secret;
  const body = Buffer.from(JSON.stringify({ id: "evt_test_synthetic", type: "refund.created" }));
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = crypto.createHmac("sha256", secret).update(`${timestamp}.${body.toString("utf8")}`).digest("hex");

  assert.equal(verifyStripeSignature(body, `t=${timestamp},v1=${signature}`), true);
  assert.equal(verifyStripeSignature(Buffer.from(`${body.toString("utf8")} `), `t=${timestamp},v1=${signature}`), false);
  assert.equal(verifyStripeSignature(body, `t=${timestamp},v1=${"0".repeat(64)}`), false);
});
