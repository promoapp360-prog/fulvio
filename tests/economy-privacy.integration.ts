// Collaudo integrato in sviluppo: dati sintetici, nessun provider o pagamento reale.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { and, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import { db, pool } from "../server/db";
import { hashPassword } from "../server/auth";
import * as t from "../shared/schema";
import { addDays, todayRome, weekdayOf } from "../server/time";

if (process.env.NODE_ENV !== "development") throw new Error("Il collaudo è consentito solo in sviluppo.");

const run = crypto.randomUUID().slice(0, 10);
const password = crypto.randomBytes(24).toString("base64url");
const ids = {
  users: [] as number[], operators: [] as number[], services: [] as number[], dogs: [] as number[], appointments: [] as number[], suppliers: [] as number[], products: [] as number[],
  variants: [] as number[], expenses: [] as number[], templates: [] as number[], orders: [] as number[],
  privacyContacts: [] as number[], imports: [] as number[], workLogs: [] as number[],
};
let adminCookie = "", managerCookie = "", operatorCookie = "";
const touchedTables = [
  "users", "operators", "operator_cost_profiles", "work_logs", "operator_services", "operator_shifts", "services", "dogs", "appointments", "appointment_events", "suppliers", "products", "product_variants",
  "stock_movements", "expenses", "expense_items", "recurring_expense_templates", "staff_settlements", "orders", "order_items",
  "payments", "privacy_contacts", "privacy_contact_history", "contact_imports", "customer_consents",
  "audit_log", "login_log",
];
async function fingerprint() {
  const rows = await Promise.all(touchedTables.map(async (table) => {
    const result = await pool.query(`SELECT md5(coalesce(string_agg(md5(row_to_json(t)::text), ',' ORDER BY row_to_json(t)::text), '')) AS hash FROM "${table}" t`);
    return [table, result.rows[0].hash];
  }));
  return Object.fromEntries(rows);
}
const before = await fingerprint();

async function call(path: string, method = "GET", body?: unknown, cookie = adminCookie) {
  const response = await fetch(`http://localhost:80/api/${path}`, {
    method,
    headers: { Cookie: cookie, "x-requested-with": "fetch", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data: any; try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data, response };
}
async function login(email: string) {
  const result = await call("auth/login", "POST", { login: email, password }, "");
  assert.equal(result.status, 200, `login ${email}: ${JSON.stringify(result.data)}`);
  const cookie = result.response.headers.getSetCookie().find((value) => value.startsWith("dp.sid="))?.split(";")[0];
  assert.ok(cookie);
  return cookie;
}
async function uploadCsv(csv: string) {
  const form = new FormData();
  form.set("source", `synthetic-${run}`);
  form.set("file", new Blob([csv], { type: "text/csv" }), `privacy-${run}.csv`);
  const response = await fetch("http://localhost:80/api/admin/privacy-contacts/import", {
    method: "POST", headers: { Cookie: adminCookie, "x-requested-with": "fetch" }, body: form,
  });
  const text = await response.text();
  let data: any; try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data };
}
async function uploadXlsx(rows: string[][]) {
  const excel: any = await import("exceljs");
  const Workbook = excel.Workbook || excel.default?.Workbook;
  const workbook = new Workbook();
  const worksheet = workbook.addWorksheet("Contatti");
  rows.forEach((row) => worksheet.addRow(row));
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer() as ArrayBuffer);
  const form = new FormData();
  form.set("source", `synthetic-xlsx-${run}`);
  form.set("file", new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `privacy-${run}.xlsx`);
  const response = await fetch("http://localhost:80/api/admin/privacy-contacts/import", {
    method: "POST", headers: { Cookie: adminCookie, "x-requested-with": "fetch" }, body: form,
  });
  const text = await response.text();
  let data: any; try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data };
}

let failure: unknown = null;
try {
  const passwordHash = await hashPassword(password);
  for (const role of ["admin", "manager", "operator"] as const) {
    const [user] = await db.insert(t.users).values({
      email: `economy-${run}-${role}@example.invalid`, passwordHash, role, firstName: "Test", lastName: `${run}-${role}`,
      permissions: ["personale", "privacy", "incassi", "statistiche", "magazzino", "shop"],
      commEmail: false, commPush: false, commRecall: false, emailVerifiedAt: new Date(),
    }).returning();
    ids.users.push(user.id);
  }
  [adminCookie, managerCookie, operatorCookie] = await Promise.all([
    login(`economy-${run}-admin@example.invalid`), login(`economy-${run}-manager@example.invalid`), login(`economy-${run}-operator@example.invalid`),
  ]);
  const [operator] = await db.insert(t.operators).values({
    name: `Test operatore ${run}`, userId: ids.users[2], active: true, bookableOnline: true, hourlyRateCents: 3400,
  }).returning();
  ids.operators.push(operator.id);

  // Ruoli: il manager vede la scheda operativa, ma non la tariffa; l'operatore non accede ai riepiloghi economici.
  const managerOperators = await call("admin/operators", "GET", undefined, managerCookie);
  assert.equal(managerOperators.status, 200);
  assert.ok(managerOperators.data.some((row: any) => row.id === operator.id));
  assert.equal("hourlyRateCents" in managerOperators.data.find((row: any) => row.id === operator.id), false);
  const adminOperators = await call("admin/operators");
  assert.equal(adminOperators.status, 200);
  assert.equal(adminOperators.data.find((row: any) => row.id === operator.id).hourlyRateCents, 3400);
  assert.equal((await call("admin/operator-cost-profiles", "GET", undefined, managerCookie)).status, 403);
  assert.equal((await call("admin/settlements", "GET", undefined, managerCookie)).status, 403);
  assert.equal((await call("admin/settlements", "GET", undefined, operatorCookie)).status, 403);
  assert.equal((await call("admin/stats?from=2026-01-01&to=2026-01-31", "GET", undefined, operatorCookie)).status, 403);
  assert.equal((await call("admin/payments?from=2026-01-01&to=2026-01-31", "GET", undefined, operatorCookie)).status, 403);
  const operatorDashboard = await call("admin/dashboard", "GET", undefined, operatorCookie);
  assert.equal(operatorDashboard.status, 200);
  assert.equal("today_cents" in operatorDashboard.data.counts, false);
  assert.equal("outstanding_cents" in operatorDashboard.data.counts, false);

  const [workLog] = await db.insert(t.workLogs).values({
    operatorId: operator.id, workDate: todayRome(), clockIn: "08:00", clockOut: "09:00", breakMin: 0,
    effectiveMin: 60, rawMin: 60, hourlyRateCents: 3400, amountCents: 3400, paid: false,
  }).returning();
  ids.workLogs.push(workLog.id);
  const managerWorklogs = await call(`admin/worklogs?from=${todayRome()}&to=${todayRome()}`, "GET", undefined, managerCookie);
  assert.equal(managerWorklogs.status, 200);
  const managerLog = JSON.stringify(managerWorklogs.data);
  assert.equal(managerLog.includes("hourlyRateCents"), false);
  assert.equal(managerLog.includes("amountCents"), false);
  assert.equal((await call(`admin/worklogs/${workLog.id}`, "PATCH", { hourlyRateCents: 99999 }, operatorCookie)).status, 403);

  const [supplier] = await db.insert(t.suppliers).values({ name: `Test fornitore ${run}`, category: "Test", active: true }).returning();
  ids.suppliers.push(supplier.id);
  const [product] = await db.insert(t.products).values({
    name: `Test prodotto ${run}`, slug: `economy-${run}`, category: "Test", brand: "Marca test",
    priceCents: 3000, costCents: 1000, stock: 4, minStock: 1, supplierId: supplier.id,
    active: true, visibleOnline: false, earnsPoints: false,
  }).returning();
  ids.products.push(product.id);
  const [variant] = await db.insert(t.productVariants).values({
    productId: product.id, name: `Variante ${run}`, sku: `SKU-${run}`, priceCents: 3500,
    costCents: 1200, stock: 2, minStock: 0, active: true,
  }).returning();
  ids.variants.push(variant.id);
  const collisionEmail = `existing-${run}@example.invalid`;
  const [existingCustomer] = await db.insert(t.users).values({
    email: collisionEmail, passwordHash, role: "customer", firstName: "Cliente", lastName: "Esistente",
    commEmail: false, commPush: false, commRecall: false, emailVerifiedAt: new Date(),
  }).returning();
  ids.users.push(existingCustomer.id);
  const [dog] = await db.insert(t.dogs).values({
    ownerId: existingCustomer.id, name: `Test cane ${run}`, species: "cane", breed: "Meticcio", size: "media",
    coatType: "liscio", coatLength: "corto",
  }).returning();
  ids.dogs.push(dog.id);
  const [service] = await db.insert(t.services).values({
    name: `Test servizio ${run}`, slug: `economy-service-${run}`, category: "Test",
    priceCents: 6000, priceFrom: false, durationMin: 30, bookable: true, active: true, visible: true,
  }).returning();
  ids.services.push(service.id);
  await db.insert(t.operatorServices).values({ operatorId: operator.id, serviceId: service.id });
  let bookingDay = "";
  for (let offset = 2; offset < 90; offset++) {
    const candidate = addDays(todayRome(), offset);
    const [closed] = await db.select({ id: t.operatorAbsences.id }).from(t.operatorAbsences)
      .where(and(isNull(t.operatorAbsences.operatorId), lte(t.operatorAbsences.startDate, candidate), gte(t.operatorAbsences.endDate, candidate))).limit(1);
    if (!closed) { bookingDay = candidate; break; }
  }
  assert.ok(bookingDay, "Giorno di prova senza chiusura globale");
  await db.insert(t.operatorShifts).values({ operatorId: operator.id, weekday: weekdayOf(bookingDay), startTime: "08:00", endTime: "18:00" });
  const quickAppointment = await call("admin/appointments", "POST", {
    customerId: existingCustomer.id, dogId: dog.id, serviceId: service.id, operatorId: operator.id,
    date: bookingDay, time: "10:00", durationMin: 30, finalPriceCents: 6000, adminNotes: "Fixture sintetica",
    notify: false,
  });
  assert.equal(quickAppointment.status, 201, JSON.stringify(quickAppointment.data));
  ids.appointments.push(quickAppointment.data.id);
  assert.equal(quickAppointment.data.status, "confermata");
  const scheduled = await call(`admin/appointments?from=${bookingDay}&to=${bookingDay}`);
  assert.equal(scheduled.status, 200);
  assert.ok(scheduled.data.some((row: any) => row.id === quickAppointment.data.id), "L'appuntamento rapido appare nell'agenda Admin.");

  const costProfile = await call(`admin/operator-cost-profiles/${operator.id}`, "PUT", {
    mode: "orario", hourlyRateCents: 3400, extraCents: 500, serviceRates: {}, note: "Riferimento sintetico",
  });
  assert.equal(costProfile.status, 200, JSON.stringify(costProfile.data));
  assert.equal(costProfile.data.calculationEnabled, false);
  assert.equal(costProfile.data.extraCents, 500);

  const today = todayRome();
  const expenseKey = crypto.randomUUID();
  const expensePayload = {
    requestKey: expenseKey, description: `Test spesa ${run}`, category: "Materiali test",
    amountCents: 2500, expenseDate: today, dueDate: today, status: "da_pagare",
    supplierId: supplier.id, notes: "Collaudo sintetico",
  };
  const duplicateExpenses = await Promise.all([
    call("admin/expenses", "POST", expensePayload), call("admin/expenses", "POST", expensePayload),
  ]);
  for (const result of duplicateExpenses) assert.ok([200, 201].includes(result.status), JSON.stringify(result.data));
  assert.equal(duplicateExpenses[0].data.expense.id, duplicateExpenses[1].data.expense.id, "La stessa chiave non duplica la spesa.");
  ids.expenses.push(duplicateExpenses[0].data.expense.id);

  const [template] = await db.insert(t.recurringExpenseTemplates).values({
    description: `Test ricorrenza ${run}`, category: "Servizi test", amountCents: 7300,
    frequency: "mensile", monthOfYear: null, dayOfMonth: Number(today.slice(8, 10)), startDate: today,
    supplierId: supplier.id, notes: "Fixture",
    createdBy: ids.users[0], updatedAt: new Date(),
  }).returning();
  ids.templates.push(template.id);
  const currentMonth = today.slice(0, 7);
  const generatedFirst = await call("admin/expense-recurring/generate", "POST", { month: currentMonth });
  const generatedAgain = await call("admin/expense-recurring/generate", "POST", { month: currentMonth });
  assert.equal(generatedFirst.status, 200, JSON.stringify(generatedFirst.data));
  assert.equal(generatedAgain.status, 200, JSON.stringify(generatedAgain.data));
  assert.equal(generatedFirst.data.created, 1);
  assert.equal(generatedAgain.data.created, 0);
  assert.ok(generatedAgain.data.skipped >= 1);
  const recurringExpense = await db.select().from(t.expenses).where(eq(t.expenses.occurrenceKey, `${template.id}:${currentMonth}`));
  assert.equal(recurringExpense.length, 1);
  ids.expenses.push(recurringExpense[0].id);

  const purchaseKey = crypto.randomUUID();
  const purchasePayload = {
    requestKey: purchaseKey, supplierId: supplier.id, expenseDate: today, dueDate: today,
    status: "da_pagare", description: `Documento ${run}`, documentNumber: `TEST-${run}`, freightCents: 300,
    items: [{ productId: product.id, variantId: null, quantity: 3, unitCostCents: 1400 }],
  };
  const duplicatePurchases = await Promise.all([
    call("admin/purchases", "POST", purchasePayload), call("admin/purchases", "POST", purchasePayload),
  ]);
  for (const result of duplicatePurchases) assert.ok([200, 201].includes(result.status), JSON.stringify(result.data));
  assert.equal(duplicatePurchases[0].data.expense.id, duplicatePurchases[1].data.expense.id, "Il replay del documento non duplica acquisto né carico.");
  ids.expenses.push(duplicatePurchases[0].data.expense.id);
  const [afterPurchase] = await db.select().from(t.products).where(eq(t.products.id, product.id));
  assert.equal(afterPurchase.stock, 7);
  assert.equal(afterPurchase.costCents, 1400);
  assert.equal((await db.select().from(t.stockMovements).where(and(eq(t.stockMovements.productId, product.id), eq(t.stockMovements.reference, `acquisto:${duplicatePurchases[0].data.expense.id}`)))).length, 1);

  const sale = await call("admin/orders/counter-sale", "POST", {
    customerId: existingCustomer.id, requestKey: crypto.randomUUID(), method: "pos",
    lines: [{ itemType: "product", productId: product.id, qty: 1, category: "Shop", unitPriceCents: 3000 }],
  });
  assert.equal(sale.status, 201, JSON.stringify(sale.data));
  ids.orders.push(sale.data.id);
  const [orderItem] = await db.select().from(t.orderItems).where(eq(t.orderItems.orderId, sale.data.id));
  assert.equal(orderItem.unitCostCentsSnapshot, 1400, "La vendita conserva il costo della merce realmente registrato al momento.");

  const report = await call(`admin/economic-dashboard?from=${today}&to=${today}&q=${encodeURIComponent(run)}`);
  assert.equal(report.status, 200, JSON.stringify(report.data).slice(0, 500));
  assert.ok(report.data.ledger.some((row: any) => row.source === "acquisto" && row.sourceId === String(duplicatePurchases[0].data.expense.id)));
  assert.ok(report.data.byCostSupplier.some((row: any) => row.id === supplier.id));
  const supplierFilteredReport = await call(`admin/economic-dashboard?from=${today}&to=${today}&supplierId=${supplier.id}&q=${encodeURIComponent(run)}`);
  assert.equal(supplierFilteredReport.status, 200, JSON.stringify(supplierFilteredReport.data).slice(0, 500));
  assert.ok(supplierFilteredReport.data.ledger.length > 0);
  assert.ok(supplierFilteredReport.data.ledger.every((row: any) => row.supplierId === supplier.id));
  const csv = await call(`admin/economic-dashboard/export?from=${today}&to=${today}&format=csv&q=${encodeURIComponent(run)}`);
  assert.equal(csv.status, 200);
  assert.match(String(csv.data), /descrizione/);
  const xlsx = await fetch(`http://localhost:80/api/admin/economic-dashboard/export?from=${today}&to=${today}&format=xlsx`, { headers: { Cookie: adminCookie } });
  assert.equal(xlsx.status, 200);
  assert.match(xlsx.headers.get("content-type") || "", /spreadsheetml/);
  const pdf = await fetch(`http://localhost:80/api/admin/economic-dashboard/export?from=${today}&to=${today}&format=pdf`, { headers: { Cookie: adminCookie } });
  assert.equal(pdf.status, 200);
  assert.match(pdf.headers.get("content-type") || "", /application\/pdf/);
  assert.equal((await pdf.text()).startsWith("%PDF"), true);

  const digits = run.replace(/\D/g, "").slice(0, 5).padEnd(5, "7");
  const csvImport = await uploadCsv([
    "id_esterno,nome,cognome,email,telefono,consenso_marketing,fonte",
    `,Nuovo,Contatto,nuovo-${run}@example.invalid,+39340${digits},si,fixture`,
    `,Possibile,Conflitto,${collisionEmail},+39341${digits},si,fixture`,
  ].join("\n"));
  assert.equal(csvImport.status, 200, JSON.stringify(csvImport.data));
  ids.imports.push(Number(csvImport.data.importId));
  assert.equal(csvImport.data.linked, 0, "Nessun contatto viene associato a un account solo per email o telefono.");
  assert.ok(csvImport.data.skipped >= 1);
  const contact = (await db.select().from(t.privacyContacts).where(eq(t.privacyContacts.email, `nuovo-${run}@example.invalid`)))[0];
  assert.ok(contact);
  ids.privacyContacts.push(contact.id);
  assert.equal(contact.linkedUserId, null);
  assert.equal(contact.consentMarketing, false);
  assert.equal(contact.marketingStatus, "da_verificare");
  const safeContactUpdate = await call(`admin/privacy-contacts/${contact.id}`, "PATCH", { marketingStatus: "da_verificare" });
  assert.equal(safeContactUpdate.status, 200);
  assert.equal("shareTokenHash" in safeContactUpdate.data, false, "L'hash del token non viene restituito dall'API Admin.");

  const xlsxImport = await uploadXlsx([
    ["id_esterno", "nome", "cognome", "email", "telefono", "consenso_marketing", "fonte"],
    ["", "Contatto", "Excel", `excel-${run}@example.invalid`, `+39342${digits}`, "si", "fixture-xlsx"],
  ]);
  assert.equal(xlsxImport.status, 200, JSON.stringify(xlsxImport.data));
  ids.imports.push(Number(xlsxImport.data.importId));
  assert.equal(xlsxImport.data.imported, 1);
  assert.equal(xlsxImport.data.linked, 0);
  const importedXlsx = (await db.select().from(t.privacyContacts).where(eq(t.privacyContacts.email, `excel-${run}@example.invalid`)))[0];
  assert.ok(importedXlsx);
  ids.privacyContacts.push(importedXlsx.id);
  assert.equal(importedXlsx.consentMarketing, false);
  assert.equal(importedXlsx.marketingStatus, "da_verificare");

  const policyResult = await pool.query("SELECT id FROM pages WHERE slug='privacy-policy' AND published=true");
  const policy = policyResult.rows[0];
  const shareLink = await call(`admin/privacy-contacts/${contact.id}/share-link`, "POST", {});
  if (policy) {
    assert.equal(shareLink.status, 200, JSON.stringify(shareLink.data));
    assert.match(shareLink.data.qrDataUrl, /^data:image\/png;base64,/);
    const token = String(shareLink.data.url).split("/privacy-consent/")[1];
    assert.ok(token);
    const publicLink = await call(`public/privacy-consent/${token}`, "GET", undefined, "");
    assert.equal(publicLink.status, 200);
    assert.equal("email" in publicLink.data, false, "Il link pubblico non rivela i dati del contatto.");
    assert.equal((await call(`public/privacy-consent/${token}`, "POST", {}, "")).status, 400, "La presa visione non può essere inviata se manca la dichiarazione.");
    const acknowledged = await call(`public/privacy-consent/${token}`, "POST", { privacyAcknowledged: true, marketingConsent: false }, "");
    assert.equal(acknowledged.status, 200);
    const [afterPrivacy] = await db.select().from(t.privacyContacts).where(eq(t.privacyContacts.id, contact.id));
    assert.equal(afterPrivacy.privacyStatus, "presa_visione");
    assert.equal(afterPrivacy.consentMarketing, false, "La presa visione non implica consenso marketing.");
    const revoked = await call(`admin/privacy-contacts/${contact.id}/share-link/revoke`, "POST", {});
    assert.equal(revoked.status, 200);
    assert.equal((await call(`public/privacy-consent/${token}`, "GET", undefined, "")).status, 404);
  } else {
    assert.equal(shareLink.status, 409, "Non viene creato un QR che punti a un'informativa non pubblicata.");
  }
  const publicFiles = await fetch("http://localhost:80/files/supplier-documents/secret-test.pdf");
  assert.equal(publicFiles.status, 404, "Gli allegati dei fornitori non sono pubblici.");

  console.log(JSON.stringify({
    economicPrivacyIntegration: "passed",
    quickAppointmentAppearsInAdminAgenda: true,
    idempotentExpenseAndPurchase: true,
    firstNoteCsvXlsxPdf: true,
    recurringExpenseIdempotency: true,
    stockAndCostSnapshot: true,
    operatorFinancialRedaction: true,
    privacyImportNoAutoLink: true,
    privacyLink: policy ? "verified" : "not run: no published privacy policy",
  }));
} catch (error) {
  failure = error;
} finally {
  const safely = async (fn: () => Promise<unknown>) => { try { await fn(); } catch (error) { console.error("Cleanup fixture failure:", error); } };
  if (ids.orders.length) {
    await safely(() => db.delete(t.payments).where(inArray(t.payments.orderId, ids.orders)));
    await safely(() => db.delete(t.orderItems).where(inArray(t.orderItems.orderId, ids.orders)));
    await safely(() => db.delete(t.orders).where(inArray(t.orders.id, ids.orders)));
  }
  if (ids.appointments.length) await safely(() => db.delete(t.appointmentEvents).where(inArray(t.appointmentEvents.appointmentId, ids.appointments)));
  if (ids.appointments.length) await safely(() => db.delete(t.appointments).where(inArray(t.appointments.id, ids.appointments)));
  if (ids.operators.length) await safely(() => db.delete(t.operatorServices).where(inArray(t.operatorServices.operatorId, ids.operators)));
  if (ids.operators.length) await safely(() => db.delete(t.operatorShifts).where(inArray(t.operatorShifts.operatorId, ids.operators)));
  if (ids.dogs.length) await safely(() => db.delete(t.dogs).where(inArray(t.dogs.id, ids.dogs)));
  if (ids.services.length) await safely(() => db.delete(t.services).where(inArray(t.services.id, ids.services)));
  if (ids.products.length) await safely(() => db.delete(t.stockMovements).where(inArray(t.stockMovements.productId, ids.products)));
  if (ids.expenses.length) {
    await safely(() => db.delete(t.expenseItems).where(inArray(t.expenseItems.expenseId, ids.expenses)));
    await safely(() => db.delete(t.expenses).where(inArray(t.expenses.id, ids.expenses)));
  }
  if (ids.templates.length) await safely(() => db.delete(t.recurringExpenseTemplates).where(inArray(t.recurringExpenseTemplates.id, ids.templates)));
  if (ids.variants.length) await safely(() => db.delete(t.productVariants).where(inArray(t.productVariants.id, ids.variants)));
  if (ids.products.length) await safely(() => db.delete(t.products).where(inArray(t.products.id, ids.products)));
  if (ids.suppliers.length) await safely(() => db.delete(t.suppliers).where(inArray(t.suppliers.id, ids.suppliers)));
  if (ids.operators.length) await safely(() => db.delete(t.operatorCostProfiles).where(inArray(t.operatorCostProfiles.operatorId, ids.operators)));
  if (ids.workLogs.length) await safely(() => db.delete(t.workLogs).where(inArray(t.workLogs.id, ids.workLogs)));
  if (ids.operators.length) await safely(() => db.delete(t.operators).where(inArray(t.operators.id, ids.operators)));
  if (ids.privacyContacts.length) {
    await safely(() => db.delete(t.customerConsents).where(inArray(t.customerConsents.privacyContactId, ids.privacyContacts)));
    await safely(() => db.delete(t.privacyContactHistory).where(inArray(t.privacyContactHistory.contactId, ids.privacyContacts)));
    await safely(() => db.delete(t.privacyContacts).where(inArray(t.privacyContacts.id, ids.privacyContacts)));
  }
  if (ids.imports.length) await safely(() => db.delete(t.contactImports).where(inArray(t.contactImports.id, ids.imports)));
  if (ids.users.length) {
    await safely(() => pool.query(`DELETE FROM "session" WHERE sess->>'userId' = ANY($1)`, [ids.users.map(String)]).then(() => undefined));
    await safely(() => db.delete(t.auditLog).where(inArray(t.auditLog.actorId, ids.users)));
    await safely(() => db.delete(t.auditLog).where(and(eq(t.auditLog.action, "login_staff"), eq(t.auditLog.entity, "user"), inArray(t.auditLog.entityId, ids.users.map(String)))));
    await safely(() => db.delete(t.loginLog).where(inArray(t.loginLog.userId, ids.users)));
    await safely(() => db.delete(t.users).where(inArray(t.users.id, ids.users)));
  }
  const after = await fingerprint();
  assert.deepEqual(after, before, "Il test rimuove tutte le fixture e non lascia modifiche ai dati esistenti.");
  await pool.end();
}
if (failure) throw failure;
