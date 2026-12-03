// Development only. Disposable fixtures, no live payment/provider/email operation.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, pool } from "../server/db";
import { hashPassword } from "../server/auth";
import * as t from "../shared/schema";
import { getFinancialSummary, paidAmountFor } from "../server/services/accounting";
import { addDays, romeToDate, todayRome } from "../server/time";
import { deleteStored } from "../server/services/storage";
import { DEFAULT_SETTINGS, getSettings } from "../server/services/settings";

if (process.env.NODE_ENV !== "development") throw new Error("Solo sviluppo");
const run = crypto.randomUUID().slice(0, 8);
const userIds: number[] = [], appIds: number[] = [], orderIds: number[] = [];
let serviceId = 0, productId = 0, dogId = 0, boardingId = 0, selfserviceId = 0;
let adminCookie = "", customerCookie = "", otherCookie = "";
const receiptKeys: string[] = [];
const password = crypto.randomBytes(24).toString("base64url");
const today = todayRome(), dateQuery = `from=${today}&to=${today}`;
const monthQuery = `from=${today.slice(0, 8)}01&to=${today}`;
const [originalPaymentSetting] = await db.select().from(t.settings).where(eq(t.settings.key, "payments"));
const tables = [t.appointments, t.payments, t.orders, t.orderItems, t.products, t.stockMovements, t.boardingRequests, t.selfserviceIncomes] as const;
async function fingerprint() {
  const data = await Promise.all(tables.map((table) => db.select().from(table as any)));
  return crypto.createHash("sha256").update(JSON.stringify(data.map((rows) => rows.map((row) => JSON.stringify(row)).sort()))).digest("hex");
}
const before = await fingerprint();
async function call(path: string, method = "GET", body?: unknown, cookie = adminCookie) {
  const response = await fetch(`http://localhost:80/api/${path}`, {
    method, headers: { Cookie: cookie, "x-requested-with": "fetch", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data: any; try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data, headers: response.headers };
}
function serverRssKb() {
  const processes = execFileSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" });
  const pids = processes.split("\n").map((line) => {
    const match = line.trim().match(/^(\d+)\s+(.*)$/);
    return match && match[2].includes("server/index.ts") && match[2].includes("node") ? Number(match[1]) : null;
  }).filter((value): value is number => value !== null);
  const rssValues = pids.map((pid) => {
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    return Number(status.match(/^VmRSS:\s+(\d+)\s+kB/m)?.[1] || 0);
  });
  return rssValues.length ? Math.max(...rssValues) : null;
}
async function login(email: string) {
  const result = await call("auth/login", "POST", { login: email, password }, "");
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result.headers.getSetCookie().find((value) => value.startsWith("dp.sid="))!.split(";")[0];
}
async function baseline() {
  const [dashboard, stats, payments] = await Promise.all([
    call("admin/dashboard"), call(`admin/stats?${dateQuery}`), call(`admin/payments?${dateQuery}`),
  ]);
  for (const result of [dashboard, stats, payments]) assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(dashboard.data.counts.today_cents, stats.data.cashSummary.totalReceivedCents);
  assert.equal(payments.data.totalCents, stats.data.cashSummary.totalReceivedCents);
  return payments.data.totalCents as number;
}
try {
  const passwordHash = await hashPassword(password);
  for (const role of ["admin", "customer", "customer"]) {
    const [user] = await db.insert(t.users).values({
      email: `finance-${run}-${userIds.length}@example.invalid`, passwordHash, firstName: "Test contabilità",
      lastName: run, role, commEmail: false, commPush: false, commRecall: false,
      emailVerifiedAt: new Date(),
    }).returning();
    userIds.push(user.id);
  }
  [adminCookie, customerCookie, otherCookie] = await Promise.all([0, 1, 2].map((i) => login(`finance-${run}-${i}@example.invalid`)));
  const base = await baseline();
  assert.equal((await call(`admin/payments?${dateQuery}`, "GET", undefined, customerCookie)).status, 403);
  assert.equal((await call("account/payments", "GET", undefined, "")).status, 401);
  const [service] = await db.insert(t.services).values({ name: `Test servizio ${run}`, slug: `finance-${run}`, category: "Test", priceCents: 5000, active: true, visible: false }).returning();
  serviceId = service.id;
  const [product] = await db.insert(t.products).values({ name: `Test prodotto ${run}`, slug: `finance-${run}`, category: "Test", priceCents: 1000, stock: 10, visibleOnline: false, earnsPoints: false }).returning();
  productId = product.id;
  const [dog] = await db.insert(t.dogs).values({ ownerId: userIds[1], name: `Test animale ${run}`, size: "media" }).returning();
  dogId = dog.id;
  for (const status of ["completata", "confermata", "attesa_pagamento"] as const) {
    const startAt = romeToDate("2001-01-02", "12:00");
    const [app] = await db.insert(t.appointments).values({
      customerId: userIds[1], dogId, serviceId, startAt, endAt: new Date(startAt.getTime() + 3600_000),
      durationMin: 60, status, estimatedPriceCents: 5000, paymentMode: status === "attesa_pagamento" ? "acconto" : "negozio", depositCents: 1000,
    }).returning();
    appIds.push(app.id);
  }
  const [boarding] = await db.insert(t.boardingRequests).values({
    customerId: userIds[1], dogId, startDate: "2001-01-01", endDate: "2001-01-02", status: "confermata", priceCents: 3000,
  }).returning();
  boardingId = boarding.id;
  const paidAt = romeToDate(today, "12:00");
  await db.insert(t.payments).values([
    { appointmentId: appIds[0], customerId: userIds[1], kind: "acconto", amountCents: 1000, method: "contanti", status: "pagato", paidAt },
    { appointmentId: appIds[0], customerId: userIds[1], kind: "saldo", amountCents: 4000, method: "pos", status: "pagato", paidAt },
    { appointmentId: appIds[0], customerId: userIds[1], kind: "rimborso", amountCents: 500, method: "contanti", status: "pagato", paidAt },
    { appointmentId: appIds[1], customerId: userIds[1], kind: "saldo", amountCents: 5000, method: "online", status: "in_attesa" },
    { boardingId, customerId: userIds[1], kind: "acconto", amountCents: 1000, method: "contanti", status: "pagato", paidAt },
  ]);
  const [ss] = await db.insert(t.selfserviceIncomes).values({ incomeDate: today, station: `Test ${run}`, method: "contanti", amountCents: 700 }).returning();
  selfserviceId = ss.id;
  assert.equal(await baseline() - base, 6200, "Solo denaro pagato, al netto dei rimborsi e incluso self-service");
  assert.equal(await paidAmountFor("appointmentId", appIds[0]), 4500);
  const saleKey = crypto.randomUUID();
  const mixedSale = {
    customerId: userIds[1], requestKey: saleKey, method: "pos",
    lines: [
      { itemType: "service", serviceId, qty: 1, unitPriceCents: 5000, lineDiscountCents: 500, category: "Toelettatura servita" },
      { itemType: "product", productId, qty: 2, unitPriceCents: 1000, lineDiscountCents: 100, category: "Shop" },
    ],
  };
  const sales = await Promise.all([call("admin/orders/counter-sale", "POST", mixedSale), call("admin/orders/counter-sale", "POST", mixedSale)]);
  for (const result of sales) assert.ok([200, 201].includes(result.status), JSON.stringify(result.data));
  assert.equal(sales[0].data.id, sales[1].data.id);
  orderIds.push(sales[0].data.id);
  assert.equal(sales[0].data.totalCents, 6400);
  assert.equal((await db.select().from(t.products).where(eq(t.products.id, productId)))[0].stock, 8);
  assert.equal((await db.select().from(t.stockMovements).where(eq(t.stockMovements.productId, productId))).length, 1);
  assert.equal((await db.select().from(t.payments).where(eq(t.payments.orderId, orderIds[0]))).length, 1);
  assert.equal(await baseline() - base, 12600);
  const saleFinance = await getFinancialSummary({ from: today, to: today, paymentIds: (await db.select().from(t.payments).where(eq(t.payments.orderId, orderIds[0]))).map((p) => p.id), selfserviceIds: [] });
  assert.equal(saleFinance.revenue.grooming, 4500);
  assert.equal(saleFinance.revenue.shop, 1900);
  const shopCategoryPayments = await call(`admin/payments?${dateQuery}&category=Shop`);
  assert.equal(shopCategoryPayments.status, 200);
  assert.equal(shopCategoryPayments.data.totalCents, 1900, "La categoria mantiene la quota corretta senza duplicare le righe ordine");
  assert.ok(shopCategoryPayments.data.rows.some((row: any) => row.orderId === orderIds[0]));
  const invalidSale = await call("admin/orders/counter-sale", "POST", { ...mixedSale, requestKey: crypto.randomUUID(), lines: [{ itemType: "product", productId, qty: 50, category: "Shop" }] });
  assert.equal(invalidSale.status, 409);
  assert.equal((await db.select().from(t.products).where(eq(t.products.id, productId)))[0].stock, 8, "Transazione rifiutata senza scarico parziale");
  const searched = await call(`admin/payments?${dateQuery}&q=${run}`);
  assert.equal(searched.status, 200);
  assert.ok(searched.data.rows.some((row: any) => row.dog === dog.name && row.description === service.name));
  assert.ok(searched.data.rows.some((row: any) => row.description.includes(product.name)));
  const monthStats = await call(`admin/stats?${monthQuery}`), monthPays = await call(`admin/payments?${monthQuery}`), dash = await call("admin/dashboard");
  assert.equal(monthStats.data.cashSummary.totalReceivedCents, monthPays.data.totalCents);
  assert.equal(dash.data.counts.month_cents, monthPays.data.totalCents);
  const syntheticCount = 2500;
  const syntheticPayments = Array.from({ length: syntheticCount }, (_, index) => {
    const paidAt = new Date(Date.UTC(2010 + (index % 15), index % 12, 1 + (index % 27), 12));
    return { customerId: userIds[1], kind: "totale" as const, method: "contanti" as const, amountCents: 123, status: "pagato" as const, paidAt, createdAt: paidAt, note: `benchmark-${run}` };
  });
  await db.insert(t.payments).values(syntheticPayments);
  const warmup = await call(`admin/payments?from=2000-01-01&to=${today}&page=1&pageSize=50`);
  assert.equal(warmup.status, 200);
  const beforeRssKb = serverRssKb();
  const benchmarkTimes: number[] = [];
  let benchmark: any;
  for (let sample = 0; sample < 3; sample++) {
    const started = performance.now();
    benchmark = await call(`admin/payments?from=2000-01-01&to=${today}&page=1&pageSize=50`);
    benchmarkTimes.push(performance.now() - started);
  }
  const benchmarkMs = benchmarkTimes.sort((a, b) => a - b)[1];
  const afterRssKb = serverRssKb();
  assert.equal(benchmark.status, 200, JSON.stringify(benchmark.data).slice(0, 500));
  assert.equal(benchmark.data.rows.length, 50, "La pagina contiene solo i movimenti richiesti");
  assert.ok(benchmark.data.pagination.totalRows >= syntheticCount, "Il conteggio include tutti i movimenti sintetici");
  const secondPage = await call(`admin/payments?from=2000-01-01&to=${today}&page=2&pageSize=50`);
  assert.equal(secondPage.status, 200);
  assert.equal(secondPage.data.totalCents, benchmark.data.totalCents, "Il totale contabile resta globale tra le pagine");
  assert.equal(secondPage.data.pagination.totalRows, benchmark.data.pagination.totalRows);
  assert.equal(secondPage.data.rows.length, 50);
  assert.equal(secondPage.data.rows.filter((row: any) => benchmark.data.rows.some((first: any) => first.id === row.id)).length, 0, "Le pagine non duplicano movimenti");
  const filteredTimes: number[] = [];
  let filteredBenchmark: any;
  for (let sample = 0; sample < 3; sample++) {
    const started = performance.now();
    filteredBenchmark = await call(`admin/payments?from=2000-01-01&to=${today}&q=benchmark-${run}&page=1&pageSize=50`);
    filteredTimes.push(performance.now() - started);
  }
  const filteredBenchmarkMs = filteredTimes.sort((a, b) => a - b)[1];
  assert.equal(filteredBenchmark.data.pagination.totalRows, syntheticCount, "Il filtro ricerca trova tutti e soli i movimenti sintetici");
  assert.equal(filteredBenchmark.data.totalCents, syntheticCount * 123, "I totali del filtro restano globali, non limitati alla pagina");
  const csvExport = await call(`admin/payments?from=2000-01-01&to=${today}&page=1&pageSize=50&format=csv`);
  assert.equal(csvExport.status, 200);
  assert.equal(String(csvExport.data).split(/\r?\n/).length - 1, benchmark.data.pagination.totalRows, "L'esportazione ignora la paginazione e include tutti i movimenti");
  console.log(JSON.stringify({
    accountingBenchmark: "after",
    syntheticPayments: syntheticCount,
    returnedRows: benchmark.data.rows.length,
    totalRows: benchmark.data.pagination.totalRows,
    responseBytes: Buffer.byteLength(JSON.stringify(benchmark.data)),
    elapsedMs: Number(benchmarkMs.toFixed(1)),
    timedSamples: 3,
    serverRssBeforeKb: beforeRssKb,
    serverRssAfterKb: afterRssKb,
    filteredRows: filteredBenchmark.data.rows.length,
    filteredTotalRows: filteredBenchmark.data.pagination.totalRows,
    filteredElapsedMs: Number(filteredBenchmarkMs.toFixed(1)),
    filteredTimedSamples: 3,
    filteredResponseBytes: Buffer.byteLength(JSON.stringify(filteredBenchmark.data)),
    exportRows: String(csvExport.data).split(/\r?\n/).length - 1,
  }));
  const pendingSale = await call("admin/orders/counter-sale", "POST", {
    customerId: userIds[1], requestKey: crypto.randomUUID(), method: "bonifico",
    lines: [{ itemType: "product", productId, qty: 1, unitPriceCents: 1000, category: "Shop" }],
  });
  assert.equal(pendingSale.status, 201, JSON.stringify(pendingSale.data)); orderIds.push(pendingSale.data.id);
  assert.equal(pendingSale.data.status, "in_attesa");
  assert.equal((await db.select().from(t.products).where(eq(t.products.id, productId)))[0].stock, 8);
  assert.equal(await baseline() - base, 12600);
  const [pendingPayment] = await db.select().from(t.payments).where(eq(t.payments.orderId, pendingSale.data.id));
  assert.equal((await call(`admin/payments/${pendingPayment.id}/review-transfer`, "POST", { action: "confirm", note: "test" }, customerCookie)).status, 403);
  assert.equal((await call(`admin/orders/${pendingSale.data.id}`, "PATCH", { status: "completato" })).status, 409);
  const reviewed = await call(`admin/payments/${pendingPayment.id}/review-transfer`, "POST", { action: "confirm", note: "Verifica sintetica, nessuna banca contattata" });
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.data));
  assert.equal((await db.select().from(t.products).where(eq(t.products.id, productId)))[0].stock, 7);
  assert.equal((await call(`admin/payments/${pendingPayment.id}/review-transfer`, "POST", { action: "confirm", note: "doppio clic" })).status, 409);
  assert.equal(await baseline() - base, 13600);
  const settings = (await call("admin/settings")).data.payments;
  const bank = { enabled: true, accountHolder: "Test non operativo", iban: "GB82WEST12345698765432", referenceTemplate: "Test {pagamento}", instructions: "Solo collaudo, non effettuare bonifici" };
  assert.equal((await call("admin/settings/payments", "PUT", { bankTransfer: { ...bank, iban: "NONVALIDO" } })).status, 400);
  assert.equal((await call("admin/settings/payments", "PUT", { bankTransfer: bank })).status, 200);
  const transfer = await call(`account/appointments/${appIds[2]}/bank-transfer`, "POST", { requestKey: crypto.randomUUID() }, customerCookie);
  assert.equal(transfer.status, 201, JSON.stringify(transfer.data));
  assert.equal(transfer.data.amountCents, 1000); assert.equal(transfer.data.status, "in_attesa");
  assert.equal((await call(`account/appointments/${appIds[2]}/bank-transfer`, "POST", { requestKey: crypto.randomUUID() }, otherCookie)).status, 404);
  const duplicate = await call(`account/appointments/${appIds[2]}/bank-transfer`, "POST", { requestKey: crypto.randomUUID() }, customerCookie);
  assert.equal(duplicate.data.id, transfer.data.id);
  const receiptForm = new FormData();
  receiptForm.append("file", new Blob([Buffer.from("%PDF-1.4\n% Synthetic transfer receipt, no personal data\n%%EOF")], { type: "application/pdf" }), "test.pdf");
  const uploaded = await fetch(`http://localhost:80/api/account/payments/${transfer.data.id}/receipt`, {
    method: "POST", headers: { Cookie: customerCookie, "x-requested-with": "fetch" }, body: receiptForm,
  });
  const uploadedData = await uploaded.json() as any;
  assert.equal(uploaded.status, 200, JSON.stringify(uploadedData));
  assert.equal(uploadedData.hasReceipt, true);
  assert.equal(uploadedData.receiptStorageKey, undefined);
  const [storedPayment] = await db.select().from(t.payments).where(eq(t.payments.id, transfer.data.id));
  receiptKeys.push(storedPayment.receiptStorageKey!);
  for (const [cookie, status] of [[customerCookie, 200], [adminCookie, 200], [otherCookie, 404], ["", 401]] as const) {
    const path = cookie === adminCookie ? "admin" : "account";
    assert.equal((await call(`${path}/payments/${transfer.data.id}/receipt`, "GET", undefined, cookie)).status, status);
  }
  assert.equal((await fetch(`http://localhost:80/files/${storedPayment.receiptStorageKey}`)).status, 404);
  const receiptOwner = await call(`account/payments/${transfer.data.id}/receipt`, "GET", undefined, customerCookie);
  assert.equal(receiptOwner.headers.get("cache-control"), "private, no-store");
  assert.match(receiptOwner.headers.get("content-disposition")!, /^attachment;/);
  const rejected = await call(`admin/payments/${transfer.data.id}/review-transfer`, "POST", { action: "reject", note: "Collaudo rifiuto" });
  assert.equal(rejected.status, 200);
  assert.equal(await baseline() - base, 13600, "Contabile o rifiuto non incrementano l'incasso");
  const outstanding = await call("admin/outstanding");
  assert.equal(outstanding.status, 200);
  assert.ok(outstanding.data.boarding.some((row: any) => row.id === boardingId && row.price - row.paid === 2000));
  assert.ok(outstanding.data.appointments.some((row: any) => row.id === appIds[1] && row.price - row.paid === 5000), "Appuntamento confermato non trattato come pagato");
  const partialOrder = await call("admin/orders/counter-sale", "POST", {
    customerId: userIds[1], requestKey: crypto.randomUUID(), method: "bonifico",
    lines: [{ itemType: "product", productId, qty: 1, unitPriceCents: 1000, category: "Shop" }],
  });
  assert.equal(partialOrder.status, 201); orderIds.push(partialOrder.data.id);
  const partial = await call("admin/payments", "POST", { orderId: partialOrder.data.id, kind: "parziale", method: "contanti", amountCents: 400 });
  assert.equal(partial.status, 201, JSON.stringify(partial.data));
  assert.equal((await db.select().from(t.products).where(eq(t.products.id, productId)))[0].stock, 7);
  const balance = await call("admin/payments", "POST", { orderId: partialOrder.data.id, kind: "saldo", method: "pos", amountCents: 600 });
  assert.equal(balance.status, 201, JSON.stringify(balance.data));
  assert.equal((await db.select().from(t.products).where(eq(t.products.id, productId)))[0].stock, 6);
  assert.equal(await paidAmountFor("orderId", partialOrder.data.id), 1000);
  assert.equal((await db.select().from(t.payments).where(and(eq(t.payments.orderId, partialOrder.data.id), eq(t.payments.method, "bonifico"))))[0].status, "annullato");
  const refund = await call("admin/payments", "POST", { orderId: partialOrder.data.id, kind: "rimborso", method: "pos", amountCents: 200 });
  assert.equal(refund.status, 201, JSON.stringify(refund.data));
  assert.equal(await paidAmountFor("orderId", partialOrder.data.id), 800);
  assert.equal((await call("admin/payments", "POST", { orderId: partialOrder.data.id, kind: "rimborso", method: "pos", amountCents: 801 })).status, 400);
  assert.equal((await call(`admin/payments/${balance.data.id}/void`, "POST", { reason: "Errore sintetico da annullare" })).status, 200);
  assert.equal(await paidAmountFor("orderId", partialOrder.data.id), 200);
  await baseline();
  // Partial transfers must record cash only; fulfillment/points wait for full coverage.
  await db.update(t.products).set({ earnsPoints: true }).where(eq(t.products.id, productId));
  const transferOrder = await call("admin/orders/counter-sale", "POST", {
    customerId: userIds[1], requestKey: crypto.randomUUID(), method: "bonifico",
    lines: [{ itemType: "product", productId, qty: 1, unitPriceCents: 1000, category: "Shop" },
      { itemType: "service", serviceId, qty: 1, unitPriceCents: 5000, category: "Toelettatura servita" }],
  });
  assert.equal(transferOrder.status, 201); orderIds.push(transferOrder.data.id);
  const [fullTransfer] = await db.select().from(t.payments).where(eq(t.payments.orderId, transferOrder.data.id));
  assert.equal((await call(`admin/payments/${fullTransfer.id}/review-transfer`, "POST", { action: "reject", note: "Sostituito da due rate di test" })).status, 200);
  const firstTransfer = await call("admin/payments", "POST", { orderId: transferOrder.data.id, kind: "parziale", method: "bonifico", amountCents: 2000 });
  assert.equal(firstTransfer.status, 201, JSON.stringify(firstTransfer.data));
  assert.equal((await call(`admin/payments/${firstTransfer.data.id}/review-transfer`, "POST", { action: "confirm", note: "Acconto sintetico verificato" })).status, 200);
  assert.equal(await paidAmountFor("orderId", transferOrder.data.id), 2000);
  const [afterPartialTransfer] = await db.select().from(t.orders).where(eq(t.orders.id, transferOrder.data.id));
  assert.equal(afterPartialTransfer.status, "in_attesa"); assert.equal(afterPartialTransfer.stockCommitted, false);
  assert.equal((await db.select().from(t.products).where(eq(t.products.id, productId)))[0].stock, 6);
  assert.equal((await db.select().from(t.loyaltyTransactions).where(eq(t.loyaltyTransactions.orderId, transferOrder.data.id))).length, 0);
  const partialOutstanding = await call("admin/outstanding");
  assert.ok(partialOutstanding.data.orders.some((row: any) => row.id === transferOrder.data.id && row.price - row.paid === 4000));
  const finalTransfer = await call("admin/payments", "POST", { orderId: transferOrder.data.id, kind: "saldo", method: "bonifico", amountCents: 4000 });
  assert.equal(finalTransfer.status, 201, JSON.stringify(finalTransfer.data));
  const finalReview = `admin/payments/${finalTransfer.data.id}/review-transfer`;
  assert.equal((await call(finalReview, "POST", { action: "confirm", note: "Saldo sintetico verificato" })).status, 200);
  assert.equal((await call(finalReview, "POST", { action: "confirm", note: "Ripetizione da rifiutare" })).status, 409);
  assert.equal(await paidAmountFor("orderId", transferOrder.data.id), 6000);
  const [afterFullTransfer] = await db.select().from(t.orders).where(eq(t.orders.id, transferOrder.data.id));
  assert.equal(afterFullTransfer.status, "completato"); assert.equal(afterFullTransfer.stockCommitted, true);
  assert.equal((await db.select().from(t.products).where(eq(t.products.id, productId)))[0].stock, 5);
  assert.equal((await db.select().from(t.stockMovements).where(eq(t.stockMovements.reference, `ordine #${transferOrder.data.id}`))).length, 1);
  assert.ok(!(await call("admin/outstanding")).data.orders.some((row: any) => row.id === transferOrder.data.id));
  const earned = await db.select().from(t.loyaltyTransactions).where(and(eq(t.loyaltyTransactions.orderId, transferOrder.data.id), eq(t.loyaltyTransactions.kind, "accumulo")));
  const loyalty = (await getSettings()).loyalty;
  assert.equal(earned.length, loyalty.enabled && loyalty.earnOnProducts && loyalty.pointsPerEuro > 0 ? 1 : 0);
  // A later balancing transfer must not downgrade fulfillment or award twice.
  await db.update(t.orders).set({ status: "spedito" }).where(eq(t.orders.id, transferOrder.data.id));
  assert.equal((await call("admin/payments", "POST", { orderId: transferOrder.data.id, kind: "rimborso", method: "pos", amountCents: 1000 })).status, 201);
  const topUp = await call("admin/payments", "POST", { orderId: transferOrder.data.id, kind: "saldo", method: "bonifico", amountCents: 1000 });
  assert.equal(topUp.status, 201);
  assert.equal((await call(`admin/payments/${topUp.data.id}/review-transfer`, "POST", { action: "confirm", note: "Riequilibrio sintetico verificato" })).status, 200);
  assert.equal((await db.select().from(t.orders).where(eq(t.orders.id, transferOrder.data.id)))[0].status, "spedito");
  assert.equal((await db.select().from(t.products).where(eq(t.products.id, productId)))[0].stock, 5);
  assert.equal((await db.select().from(t.loyaltyTransactions).where(and(eq(t.loyaltyTransactions.orderId, transferOrder.data.id), eq(t.loyaltyTransactions.kind, "accumulo")))).length, earned.length);
  const shopStats = await call(`admin/stats?${dateQuery}&category=Shop`);
  const [fixtureProduct] = await db.select().from(t.products).where(eq(t.products.id, productId));
  const [fixtureService] = await db.select().from(t.services).where(eq(t.services.id, serviceId));
  assert.ok(shopStats.data.topProducts.some((row: any) => row.name === fixtureProduct.name), "Categoria economica usata nel ranking prodotti");
  assert.ok(!(await call(`admin/stats?${dateQuery}`)).data.topProducts.some((row: any) => row.name === fixtureService.name), "Prestazioni escluse dal ranking prodotti");
  await baseline();
  // Midnight/DST in Rome: the same instant is the next local calendar day.
  const [boundary] = await db.insert(t.payments).values({ customerId: userIds[1], kind: "totale", method: "contanti", amountCents: 123, status: "pagato", paidAt: new Date("2000-06-01T22:30:00Z") }).returning();
  assert.equal((await getFinancialSummary({ from: "2000-06-02", to: "2000-06-02", paymentIds: [boundary.id], selfserviceIds: [] })).totalReceivedCents, 123);
  assert.equal((await getFinancialSummary({ from: "2000-06-01", to: "2000-06-01", paymentIds: [boundary.id], selfserviceIds: [] })).totalReceivedCents, 0);
  assert.equal((await call("admin/settings/payments", "PUT", { paypalEnabled: true })).status, 400);
  assert.equal((await call("admin/settings/payments", "PUT", { satispayEnabled: true })).status, 400);
  const beforeLink = (await call("admin/outstanding")).data;
  const previousStay = beforeLink.boarding.find((row: any) => row.id === boardingId);
  const linkTarget = { boardingId, confirmed: true };
  assert.equal((await call(`admin/payments/${boundary.id}/link`, "POST", { ...linkTarget, confirmed: false })).status, 400, "Collegamento solo dopo scelta esplicita");
  const candidates = await call(`admin/unlinked-payments?boardingId=${boardingId}&paymentId=${boundary.id}`);
  assert.equal(candidates.status, 200);
  assert.ok(candidates.data.some((row: any) => row.id === boundary.id));
  const beforeLinkCount = (await db.select().from(t.payments).where(eq(t.payments.customerId, userIds[1]))).length;
  assert.equal((await call(`admin/payments/${boundary.id}/link`, "POST", linkTarget)).status, 200);
  assert.equal((await db.select().from(t.payments).where(eq(t.payments.customerId, userIds[1]))).length, beforeLinkCount, "Collegamento senza duplicare il movimento economico");
  assert.equal((await call(`admin/payments/${boundary.id}/link`, "POST", linkTarget)).status, 409, "Impossibile collegare due volte lo stesso movimento");
  const outstandingAfterLink = (await call("admin/outstanding")).data;
  const stayDue = outstandingAfterLink.boarding.find((row: any) => row.id === boardingId);
  assert.ok(stayDue);
  assert.equal(Number(stayDue.paid), Number(previousStay.paid) + 123);
  const due = Number(stayDue.price) - Number(stayDue.paid);
  const collect = { boardingId, kind: "saldo", method: "contanti", amountCents: due, enforceOutstanding: true };
  assert.equal((await call("admin/payments", "POST", { ...collect, amountCents: due + 1 })).status, 409, "Nessun incasso sopra il residuo");
  const concurrent = await Promise.all([call("admin/payments", "POST", collect), call("admin/payments", "POST", collect)]);
  assert.deepEqual(concurrent.map(row => row.status).sort(), [201, 409], "Due clic concorrenti producono un solo saldo");
  assert.ok(!(await call("admin/outstanding")).data.boarding.some((row: any) => row.id === boardingId), "Il saldo collegato chiude il sospeso");
  const history = await call(`admin/treatments?dogId=${dogId}&scope=all`);
  assert.equal(history.status, 200, JSON.stringify(history.data));
  const stayInHistory = history.data.find((row: any) => row.historyKey === `boarding-${boardingId}`);
  assert.equal(stayInHistory.paidCents, Number(stayDue.price));
  assert.ok(history.data.some((row: any) => row.status === "confermata" && row.historyType === "Toelettatura"));
  const completedHistory = await call(`admin/treatments?dogId=${dogId}`);
  assert.ok(completedHistory.data.every((row: any) => row.status === "completata" && row.historyType !== "Pensione"), "Compatibilità dello storico trattamenti originale");
  console.log("PASS riconciliazione Dashboard/Pagamenti/Statistiche, acconti/saldi/rimborsi/self-service, vendita mista concorrente, stock atomico, bonifici manuali, permessi, contabile privata, ricerca e fuso Roma");
  console.log("PASS Incassa pensione: riconciliazione movimento esistente senza duplicarlo, saldo collegato, controllo residuo, doppio clic concorrente; storico completo con incassi, soggiorni e appuntamenti");
} finally {
  if (adminCookie) {
    const original = originalPaymentSetting?.value as any;
    const restored = await call("admin/settings/payments", "PUT", {
      ...DEFAULT_SETTINGS.payments, ...original,
      bankTransfer: { ...DEFAULT_SETTINGS.payments.bankTransfer, ...original?.bankTransfer },
    });
    assert.equal(restored.status, 200, "Ripristino impostazioni pagamenti");
  }
  // Find only fixtures from this run, including an order created before an assertion failed.
  const fixtureOrders = userIds.length ? await db.select({ id: t.orders.id }).from(t.orders).where(inArray(t.orders.customerId, userIds)) : [];
  const allOrders = [...new Set([...orderIds, ...fixtureOrders.map((row) => row.id)])];
  const fixturePayments = userIds.length ? await db.select().from(t.payments).where(inArray(t.payments.customerId, userIds)) : [];
  for (const payment of fixturePayments) if (payment.receiptStorageKey) receiptKeys.push(payment.receiptStorageKey);
  for (const key of new Set(receiptKeys)) await deleteStored(key);
  await db.transaction(async (tx) => {
    if (userIds.length) {
      const cards = await tx.select({ id: t.loyaltyCards.id }).from(t.loyaltyCards).where(inArray(t.loyaltyCards.customerId, userIds));
      if (cards.length) {
        await tx.delete(t.loyaltyTransactions).where(inArray(t.loyaltyTransactions.cardId, cards.map(card => card.id)));
        await tx.delete(t.loyaltyCards).where(inArray(t.loyaltyCards.id, cards.map(card => card.id)));
      }
      await tx.delete(t.payments).where(inArray(t.payments.customerId, userIds));
      await tx.delete(t.auditLog).where(inArray(t.auditLog.actorId, userIds));
      await tx.delete(t.loginLog).where(inArray(t.loginLog.userId, userIds));
      await tx.execute(sql`delete from email_queue where user_id in (${sql.join(userIds.map((id) => sql`${id}`), sql`, `)})`);
      await tx.delete(t.notifications).where(inArray(t.notifications.userId, userIds));
    }
    if (allOrders.length) { await tx.delete(t.orderItems).where(inArray(t.orderItems.orderId, allOrders)); await tx.delete(t.orders).where(inArray(t.orders.id, allOrders)); }
    if (appIds.length) { await tx.delete(t.appointmentEvents).where(inArray(t.appointmentEvents.appointmentId, appIds)); await tx.delete(t.appointments).where(inArray(t.appointments.id, appIds)); }
    if (boardingId) await tx.delete(t.boardingRequests).where(eq(t.boardingRequests.id, boardingId));
    if (selfserviceId) await tx.delete(t.selfserviceIncomes).where(eq(t.selfserviceIncomes.id, selfserviceId));
    if (productId) { await tx.delete(t.stockMovements).where(eq(t.stockMovements.productId, productId)); await tx.delete(t.products).where(eq(t.products.id, productId)); }
    if (dogId) await tx.delete(t.dogs).where(eq(t.dogs.id, dogId));
    if (serviceId) await tx.delete(t.services).where(eq(t.services.id, serviceId));
    if (userIds.length) await tx.delete(t.users).where(inArray(t.users.id, userIds));
  });
  if (originalPaymentSetting) await db.update(t.settings).set({ value: originalPaymentSetting.value, updatedAt: originalPaymentSetting.updatedAt }).where(eq(t.settings.key, "payments"));
  else await db.delete(t.settings).where(eq(t.settings.key, "payments"));
  for (const uid of userIds) await pool.query("delete from session where (sess->>'userId')::int=$1", [uid]);
  assert.equal(await fingerprint(), before, "Record preesistenti invariati dopo il collaudo");
  await pool.end();
}
