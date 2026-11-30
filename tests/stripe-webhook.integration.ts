// Esecuzione solo in sviluppo: fixture Stripe sintetiche, senza richieste al provider o notifiche.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { db, pool } from "../server/db";
import { hashPassword } from "../server/auth";
import * as t from "../shared/schema";
import { getFinancialSummary, getOutstanding, paidAmountFor } from "../server/services/accounting";
import { processStripeWebhookEvent } from "../server/webhooks";
import { todayRome, romeToDate } from "../server/time";

if (process.env.NODE_ENV !== "development") throw new Error("Solo sviluppo");
const run = crypto.randomUUID().slice(0, 8);
let userId = 0, dogId = 0, serviceId = 0;
let adminId = 0, adminCookie = "";
const appointmentIds: number[] = [];
const paymentIds: number[] = [];
const password = crypto.randomBytes(24).toString("base64url");

async function adminCall(path: string) {
  const response = await fetch(`http://localhost:80/api/${path}`, { headers: { Cookie: adminCookie } });
  const text = await response.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data };
}

async function cashTotals() {
  const [dashboard, stats, payments] = await Promise.all([
    adminCall("admin/dashboard"),
    adminCall(`admin/stats?from=${todayRome()}&to=${todayRome()}`),
    adminCall(`admin/payments?from=${todayRome()}&to=${todayRome()}`),
  ]);
  for (const response of [dashboard, stats, payments]) assert.equal(response.status, 200, JSON.stringify(response.data));
  assert.equal(dashboard.data.counts.today_cents, stats.data.cashSummary.totalReceivedCents);
  assert.equal(payments.data.totalCents, stats.data.cashSummary.totalReceivedCents);
  return {
    dashboard: dashboard.data.counts.today_cents as number,
    stats: stats.data.cashSummary.totalReceivedCents as number,
    payments: payments.data.totalCents as number,
  };
}

try {
  const [admin] = await db.insert(t.users).values({
    email: `stripe-admin-${run}@example.invalid`, passwordHash: await hashPassword(password),
    firstName: "Admin test Stripe", lastName: run, role: "admin", commEmail: false, commPush: false, commRecall: false,
  }).returning();
  adminId = admin.id;
  const login = await fetch("http://localhost:80/api/auth/login", {
    method: "POST", headers: { "Content-Type": "application/json", "x-requested-with": "fetch" },
    body: JSON.stringify({ login: admin.email, password }),
  });
  assert.equal(login.status, 200, await login.text());
  adminCookie = login.headers.getSetCookie().find((value) => value.startsWith("dp.sid="))!.split(";")[0];

  const [user] = await db.insert(t.users).values({
    email: `stripe-test-${run}@example.invalid`, passwordHash: "not-a-real-login",
    firstName: "Test Stripe", lastName: run, role: "customer", commEmail: false, commPush: false, commRecall: false,
  }).returning();
  userId = user.id;
  const [dog] = await db.insert(t.dogs).values({ ownerId: userId, name: `Test Stripe ${run}`, size: "media" }).returning();
  dogId = dog.id;
  const [service] = await db.insert(t.services).values({
    name: `Test Stripe ${run}`, slug: `stripe-test-${run}`, category: "Test",
    priceCents: 4000, active: true, visible: false,
  }).returning();
  serviceId = service.id;

  const appointment = async (paymentMode: "acconto" | "saldo", depositCents: number) => {
    const startAt = romeToDate(todayRome(), "12:00");
    const [created] = await db.insert(t.appointments).values({
      customerId: userId, dogId, serviceId, startAt, endAt: new Date(startAt.getTime() + 3600_000),
      durationMin: 60, status: "attesa_pagamento", estimatedPriceCents: 4000, finalPriceCents: 4000,
      paymentMode, depositCents,
    }).returning();
    appointmentIds.push(created.id);
    return created;
  };
  const depositAppointment = await appointment("acconto", 1500);
  const balanceAppointment = await appointment("saldo", 0);
  const [depositPayment] = await db.insert(t.payments).values({
    appointmentId: depositAppointment.id, customerId: userId, kind: "acconto", method: "online",
    amountCents: 1500, status: "in_attesa", provider: "stripe", providerRef: `cs_test_${run}_deposit`,
  }).returning();
  const [balancePayment] = await db.insert(t.payments).values({
    appointmentId: balanceAppointment.id, customerId: userId, kind: "saldo", method: "online",
    amountCents: 4000, status: "in_attesa", provider: "stripe", providerRef: `cs_test_${run}_balance`,
  }).returning();
  paymentIds.push(depositPayment.id, balancePayment.id);
  const baseline = await cashTotals();

  const depositSession = {
    id: depositPayment.providerRef!, amount_total: 1500, payment_intent: `pi_test_${run}_deposit`,
    metadata: { appointmentId: String(depositAppointment.id), kind: "acconto" },
  };
  const balanceSession = {
    id: balancePayment.providerRef!, amount_total: 4000, payment_intent: `pi_test_${run}_balance`,
    metadata: { appointmentId: String(balanceAppointment.id), kind: "saldo" },
  };
  const paymentEvent = (session: typeof depositSession) => ({
    id: `evt_test_${run}_${session.id}`, type: "checkout.session.completed",
    data: { object: { ...session, payment_status: "paid" } },
  });
  await processStripeWebhookEvent(paymentEvent(depositSession), { sideEffects: false });
  await processStripeWebhookEvent(paymentEvent(depositSession), { sideEffects: false });
  await processStripeWebhookEvent(paymentEvent(balanceSession), { sideEffects: false });
  await processStripeWebhookEvent(paymentEvent(balanceSession), { sideEffects: false });
  const [recordedDeposit] = await db.select().from(t.payments).where(eq(t.payments.id, depositPayment.id));
  assert.equal(recordedDeposit.status, "pagato");
  assert.equal(recordedDeposit.providerIntentRef, depositSession.payment_intent);
  assert.equal((await db.select().from(t.payments).where(eq(t.payments.providerIntentRef, balanceSession.payment_intent))).length, 1);

  const refund = { id: `re_test_${run}_deposit`, amount: 500, status: "succeeded", payment_intent: depositSession.payment_intent };
  const refundEvent = { id: `evt_test_${run}_refund`, type: "refund.created", data: { object: refund } };
  await processStripeWebhookEvent(refundEvent, { sideEffects: false });
  await processStripeWebhookEvent(refundEvent, { sideEffects: false });
  await processStripeWebhookEvent({
    id: `evt_test_${run}_charge`, type: "charge.refunded",
    data: { object: { id: `ch_test_${run}`, refunds: { data: [refund] } } },
  }, { sideEffects: false });
  const [firstRefund] = await db.select().from(t.payments).where(eq(t.payments.providerRef, refund.id));
  assert.ok(firstRefund, "Il rimborso viene registrato dal webhook");
  paymentIds.push(firstRefund.id);
  assert.equal((await db.select().from(t.payments).where(eq(t.payments.providerIntentRef, depositSession.payment_intent))).length, 2);

  assert.equal(await paidAmountFor("appointmentId", depositAppointment.id), 1000, "Acconto di 1.500 meno rimborso di 500");
  assert.equal(await paidAmountFor("appointmentId", balanceAppointment.id), 4000, "Saldo completo");
  const outstanding = await getOutstanding();
  assert.equal(Number(outstanding.appointments.find((row: any) => row.id === depositAppointment.id)?.paid), 1000);
  assert.equal(Number(outstanding.appointments.find((row: any) => row.id === depositAppointment.id)?.price) - 1000, 3000);
  assert.equal(outstanding.appointments.some((row: any) => row.id === balanceAppointment.id), false);

  const finance = await getFinancialSummary({
    from: todayRome(), to: todayRome(), paymentIds, selfserviceIds: [],
  });
  assert.equal(finance.totalReceivedCents, 5000);
  assert.equal(finance.depositsCents, 1500, "Il totale acconti resta lordo e i rimborsi sono mostrati a parte");
  assert.equal(finance.refundsCents, 500);
  assert.equal(finance.revenue.grooming, 5000);

  const appointmentViews = await Promise.all(appointmentIds.map((id) => adminCall(`admin/appointments/${id}`)));
  for (const view of appointmentViews) assert.equal(view.status, 200, JSON.stringify(view.data));
  assert.deepEqual(appointmentViews.map((view) => view.data.paidCents), [1000, 4000]);
  const after = await cashTotals();
  assert.deepEqual(after, {
    dashboard: baseline.dashboard + 5000,
    stats: baseline.stats + 5000,
    payments: baseline.payments + 5000,
  });
  console.log("PASS Checkout simulato, webhook ripetuti, acconto/saldo e rimborso riconciliati senza effetti esterni");
} finally {
  if (userId) {
    await db.transaction(async (tx) => {
      if (paymentIds.length) await tx.delete(t.payments).where(inArray(t.payments.id, paymentIds));
      if (appointmentIds.length) {
        await tx.delete(t.appointmentEvents).where(inArray(t.appointmentEvents.appointmentId, appointmentIds));
        await tx.delete(t.appointments).where(inArray(t.appointments.id, appointmentIds));
      }
      await tx.delete(t.notifications).where(eq(t.notifications.userId, userId));
      await tx.delete(t.dogs).where(eq(t.dogs.id, dogId));
      await tx.delete(t.services).where(eq(t.services.id, serviceId));
      await tx.delete(t.users).where(eq(t.users.id, userId));
    });
  }
  if (adminId) {
    await db.delete(t.loginLog).where(eq(t.loginLog.userId, adminId));
    await db.delete(t.users).where(eq(t.users.id, adminId));
    await pool.query("delete from session where (sess->>'userId')::int=$1", [adminId]);
  }
  await pool.end();
}
