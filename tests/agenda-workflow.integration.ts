// Collaudo API in sviluppo: fixture sintetiche, cleanup transazionale e impronta dati prima/dopo.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { and, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import { db, pool } from "../server/db";
import { hashPassword } from "../server/auth";
import * as t from "../shared/schema";
import { addDays, romeToDate, todayRome, weekdayOf } from "../server/time";

if (process.env.NODE_ENV !== "development") throw new Error("Il collaudo è consentito solo in sviluppo.");
const run = crypto.randomUUID().slice(0, 8);
const ids = { users: [] as number[], dogs: [] as number[], services: [] as number[], operators: [] as number[], appointments: [] as number[], boardings: [] as number[], entries: [] as number[], resources: [] as number[] };
let adminCookie = "", customerCookie = "", originalBoarding: any = null, settingsChanged = false;
const password = crypto.randomBytes(24).toString("base64url");

const affectedTables = ["appointments", "appointment_work_steps", "appointment_events", "agenda_entries", "boarding_requests", "boarding_events",
  "payments", "users", "dogs", "services", "operators", "operator_services", "operator_shifts", "customer_consents", "audit_log", "login_log",
  "email_queue", "notifications"];
async function fingerprint() {
  const tableHashes = await Promise.all(affectedTables.map(async (name) => {
    const result = await pool.query(`SELECT md5(coalesce(string_agg(md5(row_to_json(t)::text), ',' ORDER BY row_to_json(t)::text), '')) AS hash FROM "${name}" t`);
    return [name, result.rows[0].hash];
  }));
  const settings = await pool.query("SELECT md5(coalesce(string_agg(md5(jsonb_build_object('key', key, 'value', value)::text), ',' ORDER BY key), '')) AS hash FROM settings");
  return Object.fromEntries([...tableHashes, ["settings", settings.rows[0].hash]]);
}
const before = await fingerprint();
const auditBaselineResult = await pool.query("SELECT coalesce(max(id), 0)::bigint AS id FROM audit_log");
const auditBaseline = Number(auditBaselineResult.rows[0].id);

async function call(path: string, method = "GET", body?: unknown, cookie = adminCookie) {
  const response = await fetch(`http://localhost:80/api/${path}`, {
    method, headers: { Cookie: cookie, "x-requested-with": "fetch", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data: any; try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data, headers: response.headers };
}
async function login(email: string) {
  const result = await call("auth/login", "POST", { login: email, password }, "");
  assert.equal(result.status, 200, "Login del fixture");
  const cookie = result.headers.getSetCookie().find((value) => value.startsWith("dp.sid="))?.split(";")[0];
  assert.ok(cookie, "Sessione del fixture");
  return cookie;
}
async function insertAppointment(customerId: number, dogId: number, serviceId: number, startAt: Date, durationMin = 30) {
  const [appointment] = await db.insert(t.appointments).values({
    customerId, dogId, serviceId, requestedServiceIds: [serviceId], status: "richiesta",
    startAt, endAt: new Date(startAt.getTime() + durationMin * 60_000), durationMin, source: "online",
  }).returning();
  ids.appointments.push(appointment.id);
  return appointment;
}
async function cleanup() {
  const failures: unknown[] = [];
  const safe = async (fn: () => Promise<unknown>) => { try { await fn(); } catch (error) { failures.push(error); } };
  if (settingsChanged && originalBoarding) await safe(async () => {
    const result = await call("admin/settings/boarding", "PUT", originalBoarding);
    assert.equal(result.status, 200, "Ripristino impostazioni pensione");
  });
  if (ids.users.length) await safe(() => pool.query('DELETE FROM "session" WHERE sess->>\'userId\' = ANY($1)', [ids.users.map(String)]).then(() => undefined));
  if (ids.boardings.length) await safe(() => db.delete(t.payments).where(inArray(t.payments.boardingId, ids.boardings)));
  if (ids.boardings.length) await safe(() => db.delete(t.boardingEvents).where(inArray(t.boardingEvents.boardingId, ids.boardings)));
  if (ids.boardings.length) await safe(() => db.delete(t.boardingRequests).where(inArray(t.boardingRequests.id, ids.boardings)));
  if (ids.appointments.length) await safe(() => db.delete(t.appointmentEvents).where(inArray(t.appointmentEvents.appointmentId, ids.appointments)));
  if (ids.appointments.length) await safe(() => db.delete(t.appointmentWorkSteps).where(inArray(t.appointmentWorkSteps.appointmentId, ids.appointments)));
  if (ids.entries.length) await safe(() => db.delete(t.agendaEntries).where(inArray(t.agendaEntries.id, ids.entries)));
  if (ids.appointments.length) await safe(() => db.delete(t.appointments).where(inArray(t.appointments.id, ids.appointments)));
  if (ids.users.length) await safe(() => db.delete(t.customerConsents).where(inArray(t.customerConsents.userId, ids.users)));
  if (ids.users.length) await safe(() => db.delete(t.notifications).where(inArray(t.notifications.userId, ids.users)));
  if (ids.operators.length) await safe(() => db.delete(t.operatorServices).where(inArray(t.operatorServices.operatorId, ids.operators)));
  if (ids.operators.length) await safe(() => db.delete(t.operatorShifts).where(inArray(t.operatorShifts.operatorId, ids.operators)));
  if (ids.operators.length) await safe(() => db.delete(t.operators).where(inArray(t.operators.id, ids.operators)));
  if (ids.resources.length) await safe(() => db.delete(t.resources).where(inArray(t.resources.id, ids.resources)));
  if (ids.dogs.length) await safe(() => db.delete(t.dogs).where(inArray(t.dogs.id, ids.dogs)));
  if (ids.services.length) await safe(() => db.delete(t.services).where(inArray(t.services.id, ids.services)));
  if (ids.users.length) await safe(() => db.delete(t.auditLog).where(inArray(t.auditLog.actorId, ids.users)));
  if (ids.users.length) await safe(() => db.delete(t.auditLog).where(and(
    eq(t.auditLog.action, "login_staff"), eq(t.auditLog.entity, "user"), inArray(t.auditLog.entityId, ids.users.map(String)),
  )));
  if (ids.users.length) await safe(() => db.delete(t.loginLog).where(inArray(t.loginLog.userId, ids.users)));
  if (ids.users.length) await safe(() => db.delete(t.users).where(inArray(t.users.id, ids.users)));
  return failures;
}

let runError: unknown = null;
try {
  const passwordHash = await hashPassword(password);
  const [admin] = await db.insert(t.users).values({
    email: `agenda-admin-${run}@example.invalid`, passwordHash, role: "admin", firstName: "Test agenda", lastName: run,
    commEmail: false, commPush: false, emailVerifiedAt: new Date(),
  }).returning();
  ids.users.push(admin.id);
  const [customer] = await db.insert(t.users).values({
    email: `agenda-client-${run}@example.invalid`, passwordHash, role: "customer", firstName: "Test cliente", lastName: run,
    city: "Cernusco", province: "MI", cap: "20063", birthDate: "1990-01-01", consentPrivacy: true, consentDate: new Date(),
    commEmail: false, commPush: false, emailVerifiedAt: new Date(),
  }).returning();
  ids.users.push(customer.id);
  adminCookie = await login(admin.email);
  customerCookie = await login(customer.email);

  const [dog] = await db.insert(t.dogs).values({
    ownerId: customer.id, name: `Test cane ${run}`, species: "cane", breed: "Meticcio", size: "media", weightKg: "12",
    birthDate: "2020-01-01", coatType: "liscio", coatLength: "medio", food: { notes: "" },
  }).returning();
  ids.dogs.push(dog.id);
  await db.insert(t.customerConsents).values({
    userId: customer.id, kind: "privacy", granted: true, policyVersion: "test", source: "test sintetico",
    proof: "fixture test", createdBy: customer.id,
  });

  const serviceRows = await db.insert(t.services).values([
    { name: `Test fase A ${run}`, slug: `agenda-a-${run}`, category: "Test agenda", durationMin: 30, priceCents: 5000, priceFrom: false, pricingType: "fisso", bookable: true, visible: true },
    { name: `Test fase B ${run}`, slug: `agenda-b-${run}`, category: "Test agenda", durationMin: 45, priceCents: 7000, priceFrom: false, pricingType: "fisso", bookable: true, visible: true },
  ]).returning();
  ids.services.push(...serviceRows.map((service) => service.id));
  const operatorRows = await db.insert(t.operators).values([
    { name: `Test operatore A ${run}`, color: "#335577", bookableOnline: true, active: true },
    { name: `Test operatore B ${run}`, color: "#557733", bookableOnline: true, active: true },
  ]).returning();
  ids.operators.push(...operatorRows.map((operator) => operator.id));
  await db.insert(t.operatorServices).values([
    { operatorId: operatorRows[0].id, serviceId: serviceRows[0].id },
    { operatorId: operatorRows[1].id, serviceId: serviceRows[1].id },
  ]);

  const adminSettings = await call("admin/settings");
  assert.equal(adminSettings.status, 200);
  originalBoarding = adminSettings.data.boarding;
  const changed = await call("admin/settings/boarding", "PUT", { ...originalBoarding, capacityDogs: 1 });
  assert.equal(changed.status, 200, "Capienza configurabile");
  settingsChanged = true;

  let bookingDay = "";
  for (let offset = 5; offset < 55; offset++) {
    const candidate = addDays(todayRome(), offset);
    const [closed] = await db.select({ id: t.operatorAbsences.id }).from(t.operatorAbsences)
      .where(and(isNull(t.operatorAbsences.operatorId), lte(t.operatorAbsences.startDate, candidate), gte(t.operatorAbsences.endDate, candidate))).limit(1);
    if (!closed && offset <= adminSettings.data.booking.maxDaysAhead) { bookingDay = candidate; break; }
  }
  assert.ok(bookingDay, "Giorno di prova senza chiusure globali");
  await db.insert(t.operatorShifts).values(operatorRows.flatMap((operator) => Array.from({ length: 7 }, (_, weekday) => ({
    operatorId: operator.id, weekday, startTime: "08:00", endTime: "18:00",
  }))));
  const [resource] = await db.insert(t.resources).values({ name: `Test postazione ${run}`, active: true }).returning();
  ids.resources.push(resource.id);

  const availability = await call(`account/booking-availability?dogId=${dog.id}&serviceIds=${serviceRows[0].id},${serviceRows[1].id}&date=${bookingDay}`, "GET", undefined, customerCookie);
  assert.equal(availability.status, 200, "Disponibilità per cliente registrato");
  const availableSlot = availability.data.slots.find((time: string) => new Set(availability.data.operatorsBySlot[time]).size === 2);
  assert.ok(availableSlot, "Assegnazione sequenziale fra operatori con competenze diverse");

  const startAt = romeToDate(bookingDay, "10:00");
  const appointment = await insertAppointment(customer.id, dog.id, serviceRows[0].id, startAt, 75);
  const phaseSave = await call(`admin/appointments/${appointment.id}/work-steps`, "PUT", { steps: [
    { serviceId: serviceRows[0].id, operatorId: operatorRows[0].id, resourceId: resource.id, durationMin: 30, priceCents: 5000 },
    { serviceId: serviceRows[1].id, operatorId: operatorRows[1].id, durationMin: 45, priceCents: 7000 },
  ] });
  assert.equal(phaseSave.status, 200, "Fasi consecutive con operatori diversi");
  const details = await call(`admin/appointments/${appointment.id}`);
  assert.equal(details.status, 200);
  assert.equal(details.data.workSteps.length, 2);
  assert.equal(details.data.workSteps[1].startAt, details.data.workSteps[0].endAt);
  assert.deepEqual(details.data.requestedServices.map((service: any) => service.name), serviceRows.map((service) => service.name));

  const wrongSkill = await call(`admin/appointments/${appointment.id}/work-steps`, "PUT", { steps: [
    { serviceId: serviceRows[0].id, operatorId: operatorRows[0].id, durationMin: 30, priceCents: 5000 },
    { serviceId: serviceRows[1].id, operatorId: operatorRows[0].id, durationMin: 45, priceCents: 7000 },
  ] });
  assert.equal(wrongSkill.status, 400, "Competenze non aggirabili");
  const operatorConflict = await insertAppointment(customer.id, dog.id, serviceRows[0].id, romeToDate(bookingDay, "10:15"));
  const operatorResult = await call(`admin/appointments/${operatorConflict.id}/work-steps`, "PUT", { steps: [
    { serviceId: serviceRows[0].id, operatorId: operatorRows[0].id, durationMin: 30, priceCents: 5000 },
  ] });
  assert.equal(operatorResult.status, 409, "Conflitto operatore rifiutato");
  const resourceConflict = await insertAppointment(customer.id, dog.id, serviceRows[0].id, romeToDate(bookingDay, "10:15"));
  const resourceResult = await call(`admin/appointments/${resourceConflict.id}/work-steps`, "PUT", { steps: [
    { serviceId: serviceRows[0].id, resourceId: resource.id, durationMin: 30, priceCents: 5000 },
  ] });
  assert.equal(resourceResult.status, 409, "Conflitto postazione rifiutato");

  const block = await call("admin/agenda-entries", "POST", {
    kind: "blocco", title: "Blocco sintetico", notes: "solo test", operatorId: operatorRows[0].id,
    date: bookingDay, startTime: "15:00", endTime: "15:30", blocksAvailability: true,
  });
  assert.equal(block.status, 201);
  ids.entries.push(block.data.id);
  const note = await call("admin/agenda-entries", "POST", {
    kind: "nota", title: "Nota sintetica", notes: "solo test", date: bookingDay,
    startTime: "16:00", endTime: "16:30", blocksAvailability: false,
  });
  assert.equal(note.status, 201);
  ids.entries.push(note.data.id);
  const blockConflict = await insertAppointment(customer.id, dog.id, serviceRows[0].id, romeToDate(bookingDay, "15:05"));
  const blockResult = await call(`admin/appointments/${blockConflict.id}/work-steps`, "PUT", { steps: [
    { serviceId: serviceRows[0].id, operatorId: operatorRows[0].id, durationMin: 30, priceCents: 5000 },
  ] });
  assert.equal(blockResult.status, 409, "Il blocco impedisce un nuovo trattamento");
  assert.equal((await call(`admin/agenda-entries?from=${bookingDay}&to=${bookingDay}`)).data.length, 2);
  assert.equal((await call("admin/agenda-entries", "GET", undefined, customerCookie)).status, 403, "Permessi agenda non esposti ai clienti");

  const [dog2] = await db.insert(t.dogs).values({ ownerId: customer.id, name: `Test cane B ${run}`, species: "cane", breed: "Meticcio", size: "media" }).returning();
  const [dog3] = await db.insert(t.dogs).values({ ownerId: customer.id, name: `Test cane C ${run}`, species: "cane", breed: "Meticcio", size: "media" }).returning();
  ids.dogs.push(dog2.id, dog3.id);
  let boardingDay = "";
  for (let offset = 90; offset < 300; offset++) {
    const candidate = addDays(todayRome(), offset);
    const candidateEnd = addDays(candidate, 2);
    const [overlap] = await db.select({ id: t.boardingRequests.id }).from(t.boardingRequests).where(and(
      inArray(t.boardingRequests.status, ["confermata", "in_corso"]), lte(t.boardingRequests.startDate, candidateEnd), gte(t.boardingRequests.endDate, candidate),
    )).limit(1);
    if (!overlap) { boardingDay = candidate; break; }
  }
  assert.ok(boardingDay, "Intervallo libero per il test capienza");
  const boardingEndDay = addDays(boardingDay, 2);
  const boardingInput = (dogId: number, startDate: string, endDate: string, checkInTime: string, checkOutTime: string) => ({
    customerId: customer.id, dogId, startDate, endDate, checkInTime, checkOutTime, priceCents: 10_000,
    needs: "test", customerNotes: "", adminNotes: "Fixture sintetica", feedingNotes: "Solo test",
  });
  const firstBoarding = await call("admin/boarding", "POST", boardingInput(dog.id, boardingDay, boardingEndDay, "10:00", "12:00"));
  assert.equal(firstBoarding.status, 201, "Soggiorno multi-giorno inserito");
  ids.boardings.push(firstBoarding.data.id);
  assert.equal(firstBoarding.data.startDate, boardingDay);
  assert.equal(firstBoarding.data.endDate, boardingEndDay);
  const overlapDuringStay = await call("admin/boarding", "POST", boardingInput(dog2.id, addDays(boardingDay, 1), addDays(boardingDay, 1), "11:00", "13:00"));
  assert.equal(overlapDuringStay.status, 409, "Capienza considera la sovrapposizione nel giorno intermedio");

  const consecutiveBoarding = await call("admin/boarding", "POST", boardingInput(dog2.id, boardingEndDay, addDays(boardingEndDay, 1), "12:00", "14:00"));
  assert.equal(consecutiveBoarding.status, 201, "Soggiorni consecutivi al cambio giorno non si sovrappongono");
  ids.boardings.push(consecutiveBoarding.data.id);
  assert.equal(consecutiveBoarding.data.plannedCheckInAt, romeToDate(boardingEndDay, "12:00").toISOString());

  const blockedMove = await call(`admin/boarding/${consecutiveBoarding.data.id}`, "PATCH", {
    plannedCheckInDate: addDays(boardingDay, 1), plannedCheckInTime: "11:00",
    plannedCheckOutDate: addDays(boardingDay, 2), plannedCheckOutTime: "13:00",
  });
  assert.equal(blockedMove.status, 409, "Spostamento dentro la permanenza esistente rifiutato per capienza");
  const allowedMove = await call(`admin/boarding/${consecutiveBoarding.data.id}`, "PATCH", {
    plannedCheckInDate: addDays(boardingEndDay, 1), plannedCheckInTime: "14:00",
    plannedCheckOutDate: addDays(boardingEndDay, 2), plannedCheckOutTime: "16:00",
  });
  assert.equal(allowedMove.status, 200, "Spostamento verso un intervallo libero accettato");
  assert.equal(allowedMove.data.startDate, addDays(boardingEndDay, 1), "La data iniziale viene riallineata all’orario pianificato");
  assert.equal(allowedMove.data.endDate, addDays(boardingEndDay, 2), "La data finale viene riallineata all’orario pianificato");
  assert.equal(allowedMove.data.plannedCheckInAt, romeToDate(addDays(boardingEndDay, 1), "14:00").toISOString());

  const releasedSlot = await call("admin/boarding", "POST", boardingInput(dog3.id, boardingEndDay, addDays(boardingEndDay, 1), "12:00", "14:00"));
  assert.equal(releasedSlot.status, 201, "Spostando un soggiorno, la capienza viene liberata nell’intervallo precedente");
  ids.boardings.push(releasedSlot.data.id);

  const actualCheckInAt = romeToDate(boardingDay, "10:07");
  await db.update(t.boardingRequests).set({ status: "in_corso", actualCheckInAt }).where(eq(t.boardingRequests.id, firstBoarding.data.id));
  const [deposit] = await db.insert(t.payments).values({
    boardingId: firstBoarding.data.id, customerId: customer.id, kind: "acconto", amountCents: 2_000,
    method: "contanti", status: "pagato", paidAt: romeToDate(boardingDay, "10:08"),
    note: "Pagamento sintetico di test", createdBy: admin.id,
  }).returning();
  assert.ok(deposit.id);
  const requestKey = crypto.randomUUID();
  const finishInput = {
    checkoutDate: boardingEndDay, checkoutTime: "12:00", extras: [{ name: "Extra sintetico", priceCents: 500 }],
    amountCents: 2_500, method: "contanti", note: "Collaudo sintetico, nessun incasso reale", requestKey,
  };
  const finished = await call(`admin/boarding/${firstBoarding.data.id}/finish`, "POST", finishInput);
  assert.equal(finished.status, 200, "Chiusura guidata e pagamento registrato");
  assert.equal(finished.data.boarding.priceCents, 10_500);
  assert.equal(new Date(finished.data.boarding.actualCheckInAt).toISOString(), actualCheckInAt.toISOString());
  assert.equal(new Date(finished.data.boarding.actualCheckOutAt).toISOString(), romeToDate(boardingEndDay, "12:00").toISOString());
  assert.equal(finished.data.duplicate, false);
  const completedList = await call("admin/boarding");
  const completedBoarding = completedList.data.find((item: any) => item.id === firstBoarding.data.id);
  assert.equal(completedBoarding.paidCents, 4_500, "Acconto e saldo sintetici conteggiati");
  assert.equal(completedBoarding.outstandingCents, 6_000, "Residuo calcolato sul totale comprensivo degli extra");
  const repeated = await call(`admin/boarding/${firstBoarding.data.id}/finish`, "POST", finishInput);
  assert.equal(repeated.status, 200);
  assert.equal(repeated.data.duplicate, true);
  const payments = await db.select({ id: t.payments.id }).from(t.payments).where(eq(t.payments.boardingId, firstBoarding.data.id));
  assert.equal(payments.length, 2, "Nessun pagamento duplicato dopo richiesta ripetuta");
} catch (error) {
  runError = error;
} finally {
  const cleanupErrors = await cleanup();
  if (cleanupErrors.length) runError = runError ? new AggregateError([runError, new Error(`Cleanup fixture non riuscito (${cleanupErrors.length} errori).`)]) : new Error(`Cleanup fixture non riuscito (${cleanupErrors.length} errori).`);
  try {
    const after = await fingerprint();
    const changed = Object.keys(before).filter((table) => before[table] !== after[table]);
    if (changed.length) {
      const error = new Error(`Impronta dati diversa dopo cleanup: ${changed.join(", ")}.`);
      runError = runError ? new AggregateError([runError, error]) : error;
    }
  } catch (error) { runError = runError ? new AggregateError([runError, error]) : error; }
  try {
    const auditRows = await pool.query("SELECT action, entity, actor_id FROM audit_log WHERE id > $1 ORDER BY id", [auditBaseline]);
    if (auditRows.rows.length) {
      const summary = auditRows.rows.map((row) => `${row.action}/${row.entity}/actor:${row.actor_id ?? "null"}`).join(", ");
      runError = runError ? new AggregateError([runError, new Error(`Audit del test non ripuliti: ${summary}`)]) : new Error(`Audit del test non ripuliti: ${summary}`);
    }
  } catch (error) { runError = runError ? new AggregateError([runError, error]) : error; }
  await pool.end();
}
if (runError) throw runError;
console.log("Collaudo agenda/pensione superato: competenze, fasi, conflitti, capienza, chiusura idempotente; fixture rimosse e impronta invariata.");
