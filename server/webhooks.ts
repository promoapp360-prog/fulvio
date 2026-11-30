import express, { Router } from "express";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "./db";
import { payments, appointments, orders, users } from "../shared/schema";
import { verifyStripeSignature } from "./services/payments";
import { logEvent, paidTotal } from "./services/appointments";
import { notifyAppointmentConfirmed, pushAppointmentConfirmed } from "./services/appointment-mail";
import { scheduleOneSignalReminder } from "./services/onesignal";
import { kickQueue } from "./services/email";
import { commitStock } from "./services/shop";
import { notifyUser, notifyStaff } from "./services/notify";

const r = Router();

/** Webhook Stripe: unica fonte di verità per l'esito dei pagamenti online. Idempotente. */
r.post("/stripe", express.raw({ type: "application/json", limit: "1mb" }), async (req, res) => {
  if (!verifyStripeSignature(req.body as Buffer, req.get("stripe-signature"))) return res.status(400).send("firma non valida");
  try {
    const event = JSON.parse((req.body as Buffer).toString("utf8"));
    await processStripeWebhookEvent(event);
    res.json({ received: true });
  } catch (e) {
    console.error("[stripe webhook]", e);
    res.status(500).json({ error: "errore" });
  }
});

/** Applica un evento Stripe. I test disabilitano soltanto email, push e notifiche staff. */
export async function processStripeWebhookEvent(event: any, options: { sideEffects?: boolean } = {}) {
  const sideEffects = options.sideEffects !== false;
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    const session = event.data.object as CheckoutSession & { payment_status?: string };
    if (session.payment_status !== "paid") return;
    if (sideEffects) await handlePaid(session);
    else await processPaidCheckout(session, { sendConfirmationNotice: false });
  }
  if (event.type === "checkout.session.expired" || event.type === "checkout.session.async_payment_failed") {
    await db.update(payments).set({ status: event.type.endsWith("expired") ? "annullato" : "fallito" })
      .where(and(eq(payments.provider, "stripe"), eq(payments.providerRef, event.data.object.id), eq(payments.status, "in_attesa")));
  }
  if (event.type === "refund.created" || event.type === "refund.updated" || event.type === "refund.failed") {
    await processStripeRefund({ ...event.data.object, ...(event.type === "refund.failed" ? { status: "failed" } : {}) });
  }
  if (event.type === "charge.refunded") {
    const refunds = event.data.object.refunds?.data || [];
    if (!refunds.length) throw new Error("Webhook charge.refunded senza dettagli dei rimborsi");
    for (const refund of refunds) await processStripeRefund(refund);
  }
}

type CheckoutSession = {
  id: string;
  amount_total: number;
  payment_intent?: string | { id: string } | null;
  metadata?: Record<string, string>;
};

/** Registra il pagamento e lo collega al PaymentIntent, senza effetti di comunicazione. */
export async function processPaidCheckout(session: CheckoutSession, options: { sendConfirmationNotice?: boolean } = {}) {
  const sessionId = session.id;
  const amountTotal = session.amount_total;
  if (!sessionId || !Number.isSafeInteger(amountTotal) || amountTotal <= 0) throw new Error("Sessione Checkout non valida");
  const intentId = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
  let confirmedAppointmentId: number | null = null;
  const result = await db.transaction(async (tx) => {
    // aggiorna solo se ancora "in_attesa": evita il doppio conteggio in caso di webhook ripetuti
    const [p] = await tx.update(payments).set({
      status: "pagato", paidAt: new Date(), amountCents: amountTotal,
      ...(intentId ? { providerIntentRef: intentId } : {}),
    })
      .where(and(eq(payments.provider, "stripe"), eq(payments.providerRef, sessionId), eq(payments.status, "in_attesa"))).returning();
    if (!p) return null;
    if (p.appointmentId) {
      await logEvent(tx, p.appointmentId, null, "pagamento_online", null, null, { amountCents: amountTotal, sessionId });
      const [a] = await tx.select().from(appointments).where(eq(appointments.id, p.appointmentId));
      const due = a.paymentMode === "saldo" ? (a.finalPriceCents ?? a.estimatedPriceCents ?? 0) : (a.depositCents ?? 0);
      if (a.status === "attesa_pagamento" && (await paidTotal(a.id, tx)) >= due) {
        await tx.update(appointments).set({ status: "confermata", updatedAt: new Date() }).where(eq(appointments.id, a.id));
        await logEvent(tx, a.id, null, "conferma_pagamento", "attesa_pagamento", "confermata");
        if (options.sendConfirmationNotice !== false) await notifyAppointmentConfirmed(a.id, tx);
        confirmedAppointmentId = a.id;
      }
    }
    if (p.orderId) {
      await tx.update(orders).set({ status: "pagato", updatedAt: new Date() }).where(and(eq(orders.id, p.orderId), eq(orders.status, "in_attesa")));
      await commitStock(tx, p.orderId, null);
    }
    return p;
  });
  return { payment: result, confirmedAppointmentId };
}

async function handlePaid(session: CheckoutSession) {
  const { payment: result, confirmedAppointmentId } = await processPaidCheckout(session);
  if (!result) return;
  kickQueue();
  if (confirmedAppointmentId) await pushAppointmentConfirmed(confirmedAppointmentId);
  if (result.appointmentId) await scheduleOneSignalReminder(result.appointmentId);
  const [u] = result.customerId ? await db.select().from(users).where(eq(users.id, result.customerId)) : [];
  if (u) await notifyUser(u, { title: "Pagamento ricevuto", body: `Abbiamo ricevuto ${(session.amount_total / 100).toFixed(2)} €. Grazie!`, url: result.orderId ? "/account/ordini" : "/account/appuntamenti" });
  await notifyStaff("pagamenti", { title: "Pagamento online ricevuto", body: `${(session.amount_total / 100).toFixed(2)} € ${result.orderId ? "ordine #" + result.orderId : "appuntamento #" + result.appointmentId}`, url: "/admin/pagamenti" });
}

type StripeRefund = {
  id: string;
  amount: number;
  status?: string | null;
  payment_intent?: string | { id: string } | null;
};

/** Registra ogni rimborso Stripe come movimento distinto, deduplicato dal suo refund ID. */
export async function processStripeRefund(refund: StripeRefund) {
  const refundId = refund.id;
  const amountCents = refund.amount;
  const intentId = typeof refund.payment_intent === "string" ? refund.payment_intent : refund.payment_intent?.id;
  if (!refundId || !intentId || !Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new Error("Rimborso Stripe non valido o senza PaymentIntent");
  }
  const status = refund.status === "succeeded" ? "pagato"
    : refund.status === "failed" ? "fallito"
      : refund.status === "canceled" ? "annullato" : "in_attesa";

  return db.transaction(async (tx) => {
    const [original] = await tx.select().from(payments)
      .where(and(eq(payments.provider, "stripe"), eq(payments.providerIntentRef, intentId), eq(payments.status, "pagato")))
      .for("update").limit(1);
    if (!original) throw new Error(`Pagamento Stripe non trovato per il PaymentIntent ${intentId}`);

    const [existing] = await tx.select().from(payments)
      .where(and(eq(payments.provider, "stripe"), eq(payments.providerRef, refundId))).limit(1);
    if (existing) {
      if (existing.providerIntentRef !== intentId) throw new Error("ID rimborso Stripe già associato a un altro pagamento");
      if (existing.status === "in_attesa" && status !== "in_attesa") {
        const [updated] = await tx.update(payments).set({ status, paidAt: status === "pagato" ? new Date() : null })
          .where(and(eq(payments.id, existing.id), eq(payments.status, "in_attesa"))).returning();
        return updated || existing;
      }
      return existing;
    }

    if (status === "pagato" || status === "in_attesa") {
      const committed = await tx.select({
        cents: sql<number>`coalesce(sum(${payments.amountCents}), 0)::int`,
      }).from(payments).where(and(
        eq(payments.provider, "stripe"), eq(payments.providerIntentRef, intentId),
        eq(payments.kind, "rimborso"), inArray(payments.status, ["in_attesa", "pagato"]),
      ));
      if (Number(committed[0]?.cents || 0) + amountCents > original.amountCents) {
        throw new Error("Il rimborso Stripe supera l'importo del pagamento");
      }
    }
    const [created] = await tx.insert(payments).values({
      appointmentId: original.appointmentId, orderId: original.orderId, boardingId: original.boardingId,
      customerId: original.customerId, kind: "rimborso", method: "online", amountCents, status,
      provider: "stripe", providerRef: refundId, providerIntentRef: intentId,
      reason: "Rimborso Stripe", paidAt: status === "pagato" ? new Date() : null,
    }).returning();
    return created;
  });
}

export default r;
