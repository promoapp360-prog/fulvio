import { and, eq, sql } from "drizzle-orm";
import type { Response } from "express";
import { db } from "../db";
import { appointments, orders, payments, products, orderItems, boardingRequests } from "../../shared/schema";
import { HttpError } from "../util";
import { getSettings } from "./settings";
import { paidAmountFor } from "./accounting";
import { commitStock } from "./shop";
import { awardForAmount, ensureCard, redeem } from "./loyalty";
import { readStored } from "./storage";
import { logEvent } from "./appointments";
import { notifyAppointmentConfirmed } from "./appointment-mail";

export function safePayment(payment: typeof payments.$inferSelect) {
  const { receiptStorageKey, receiptMime, receiptFileName, ...safe } = payment;
  return { ...safe, hasReceipt: !!receiptStorageKey };
}

/** Only an authenticated owner can create a transfer for a payment actually requested by the salon. */
export async function requestAppointmentTransfer(appointmentId: number, customerId: number, requestKey: string) {
  const settings = await getSettings();
  const bank = settings.payments.bankTransfer;
  if (!bank?.enabled || !bank.accountHolder || !bank.iban) throw new HttpError(400, "Il bonifico non è attivo.");
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(777, ${appointmentId}::int)`);
    const [appointment] = await tx.select().from(appointments)
      .where(and(eq(appointments.id, appointmentId), eq(appointments.customerId, customerId))).for("update");
    if (!appointment) throw new HttpError(404, "Appuntamento non trovato.");
    if (appointment.status !== "attesa_pagamento") throw new HttpError(400, "Non è richiesto un pagamento per questo appuntamento.");
    const [existing] = await tx.select().from(payments).where(and(
      eq(payments.appointmentId, appointmentId), eq(payments.customerId, customerId),
      eq(payments.method, "bonifico"), eq(payments.status, "in_attesa"),
    ));
    if (existing) return safePayment(existing);
    const total = appointment.paymentMode === "saldo"
      ? (appointment.finalPriceCents ?? appointment.estimatedPriceCents ?? 0)
      : (appointment.depositCents ?? 0);
    const due = total - await paidAmountFor("appointmentId", appointmentId, tx);
    if (due <= 0) throw new HttpError(400, "L'importo richiesto è già saldato.");
    const [payment] = await tx.insert(payments).values({
      appointmentId, customerId, requestKey, kind: appointment.paymentMode === "saldo" ? "saldo" : "acconto",
      amountCents: due, method: "bonifico", status: "in_attesa", reason: `Bonifico appuntamento #${appointmentId}`,
    }).returning();
    return safePayment(payment);
  });
}

/** Lock the same object as cash registrations; receipt upload is never proof of payment. */
export async function reviewTransfer(paymentId: number, actorId: number, action: "confirm" | "reject", note: string) {
  return db.transaction(async (tx) => {
    const [initial] = await tx.select().from(payments).where(eq(payments.id, paymentId));
    if (!initial) throw new HttpError(404, "Pagamento non trovato.");
    if (initial.appointmentId) await tx.execute(sql`SELECT pg_advisory_xact_lock(777, ${initial.appointmentId}::int)`);
    if (initial.orderId) await tx.select().from(orders).where(eq(orders.id, initial.orderId)).for("update");
    if (initial.boardingId) await tx.select().from(boardingRequests).where(eq(boardingRequests.id, initial.boardingId)).for("update");
    const [payment] = await tx.select().from(payments).where(eq(payments.id, paymentId)).for("update");
    if (payment.method !== "bonifico" || payment.status !== "in_attesa") throw new HttpError(409, "Il bonifico è già stato lavorato o non è verificabile.");
    const order = payment.orderId ? (await tx.select().from(orders).where(eq(orders.id, payment.orderId)))[0] : null;
    if (action === "confirm") {
      if (payment.appointmentId) {
        const [appointment] = await tx.select().from(appointments).where(eq(appointments.id, payment.appointmentId)).for("update");
        if (!appointment || ["annullata", "rifiutata", "assente"].includes(appointment.status)) throw new HttpError(409, "L'appuntamento non è più pagabile. Verifica manualmente il movimento.");
        const due = (appointment.finalPriceCents ?? appointment.estimatedPriceCents ?? payment.amountCents)
          - await paidAmountFor("appointmentId", appointment.id, tx);
        if (payment.amountCents > due) throw new HttpError(409, "Risultano già altri incassi o un importo modificato. Verifica il residuo prima di confermare.");
      }
      if (order) {
        if (order.status === "annullato") throw new HttpError(409, "L'ordine è annullato.");
        const due = order.totalCents - await paidAmountFor("orderId", order.id, tx);
        if (payment.amountCents > due) throw new HttpError(409, "Il bonifico supera il residuo dell'ordine.");
        // This payment is still pending here: only its addition to prior receipts
        // may complete the order. Partial transfers must not fulfill the sale.
        if (payment.amountCents >= due) {
          if (!order.stockCommitted) {
            await commitStock(tx, order.id, actorId, order.channel === "negozio" ? "vendita_negozio" : "vendita");
            if (order.pointsUsed > 0 && order.customerId && order.channel === "negozio") {
              const card = await ensureCard(order.customerId, tx);
              await redeem(card.id, order.pointsUsed, `Sconto punti – vendita #${order.id}`, { orderId: order.id, valueCents: order.pointsDiscountCents, createdBy: actorId }, tx);
            }
            if (order.customerId) {
              const [eligible] = await tx.select({ cents: sql<number>`coalesce(sum(greatest(0, ${orderItems.qty} * ${orderItems.unitPriceCents} - ${orderItems.lineDiscountCents})),0)::int` })
                .from(orderItems).innerJoin(products, eq(products.id, orderItems.productId))
                .where(and(eq(orderItems.orderId, order.id), eq(products.earnsPoints, true)));
              await awardForAmount(order.customerId, Math.min(Number(eligible?.cents || 0), order.totalCents), `Ordine shop #${order.id}`, { orderId: order.id, createdBy: actorId, target: "shop" }, tx);
            }
          }
          if (order.status === "in_attesa") await tx.update(orders).set({
            status: order.channel === "negozio" ? "completato" : "pagato", updatedAt: new Date(),
          }).where(eq(orders.id, order.id));
        }
      }
      if (payment.boardingId) {
        const [boarding] = await tx.select().from(boardingRequests).where(eq(boardingRequests.id, payment.boardingId));
        if (!boarding || !["confermata", "in_corso", "completata"].includes(boarding.status)) throw new HttpError(409, "Il soggiorno non è pagabile.");
        const due = (boarding.priceCents ?? payment.amountCents) - await paidAmountFor("boardingId", boarding.id, tx);
        if (payment.amountCents > due) throw new HttpError(409, "Il bonifico supera il residuo del soggiorno.");
      }
    }
    const [updated] = await tx.update(payments).set({
      status: action === "confirm" ? "pagato" : "annullato",
      paidAt: action === "confirm" ? new Date() : null,
      note: `${payment.note ? `${payment.note}\n` : ""}${action === "confirm" ? "BONIFICO VERIFICATO" : "BONIFICO RIFIUTATO"}: ${note}`,
      createdBy: actorId,
    }).where(eq(payments.id, paymentId)).returning();
    let confirmedAppointmentId: number | null = null;
    if (payment.appointmentId) {
      await logEvent(tx, payment.appointmentId, actorId, `bonifico_${action}`, null, null, { paymentId, amountCents: payment.amountCents });
      const [appointment] = await tx.select().from(appointments).where(eq(appointments.id, payment.appointmentId));
      const due = appointment.paymentMode === "saldo"
        ? (appointment.finalPriceCents ?? appointment.estimatedPriceCents ?? 0)
        : (appointment.depositCents ?? 0);
      if (action === "confirm" && appointment.status === "attesa_pagamento" && await paidAmountFor("appointmentId", appointment.id, tx) >= due) {
        await tx.update(appointments).set({ status: "confermata", updatedAt: new Date() }).where(eq(appointments.id, appointment.id));
        await logEvent(tx, appointment.id, actorId, "conferma_pagamento", "attesa_pagamento", "confermata");
        await notifyAppointmentConfirmed(appointment.id, tx);
        confirmedAppointmentId = appointment.id;
      }
    }
    return { payment: updated, confirmedAppointmentId };
  });
}

export async function sendTransferReceipt(payment: typeof payments.$inferSelect, res: Response) {
  if (!payment.receiptStorageKey || !payment.receiptMime) throw new HttpError(404, "Contabile non presente.");
  const buffer = await readStored(payment.receiptStorageKey);
  if (!buffer) throw new HttpError(404, "Contabile non disponibile.");
  res.set({
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Type": payment.receiptMime,
    "Content-Disposition": `attachment; filename="contabile-${payment.id}.${payment.receiptMime === "application/pdf" ? "pdf" : "webp"}"`,
  }).send(buffer);
}
