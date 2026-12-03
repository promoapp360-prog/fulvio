import { Router } from "express";
import { z } from "zod";
import { and, asc, desc, eq, gte, gt, inArray, lt, sql, isNotNull, or } from "drizzle-orm";
import { db } from "../../db";
import { appointments, appointmentEvents, appointmentPhotos, appointmentWorkSteps, agendaEntries, dogs, guestBookings, guestBookingEvents, guestCustomers, guestDogs, operators, operatorServices, resources, services, users, payments } from "../../../shared/schema";
import { requirePerm, hasPerm } from "../../auth";
import { applyAction, logEvent, paidTotal } from "../../services/appointments";
import { assertSlotFree, assertResourceSlotFree, lockOperatorDay, lockResourceDay, quote, operatorSlots, availability, compatibleOperatorsForServices } from "../../services/availability";
import { notifyUser } from "../../services/notify";
import { notifyAppointmentConfirmed } from "../../services/appointment-mail";
import { cancelOneSignalAppointmentReminder, scheduleOneSignalReminder } from "../../services/onesignal";
import { audit } from "../../services/audit";
import { h, HttpError, id, zDay, zTime, zOptStr } from "../../util";
import { romeToDate, addDays, dateToRome, fmtRome } from "../../time";
import { readStored } from "../../services/storage";
import { sequenceWorkSteps } from "../../../shared/agenda-workflow";

const r = Router();
// A proposal reserves its proposed time, not the superseded original time.
const planningStartAt = sql<Date>`case when ${appointments.status}='proposta' then coalesce(${appointments.proposedStartAt}, ${appointments.startAt}) else ${appointments.startAt} end`;
const planningOperatorId = sql<number>`case when ${appointments.status}='proposta' then coalesce(${appointments.proposedOperatorId}, ${appointments.operatorId}, ${appointments.reservedOperatorId}) else coalesce(${appointments.operatorId}, ${appointments.reservedOperatorId}) end`;

const baseSelect = {
  id: appointments.id, startAt: appointments.startAt, endAt: appointments.endAt, durationMin: appointments.durationMin, status: appointments.status,
  operatorId: appointments.operatorId, serviceId: appointments.serviceId, dogId: appointments.dogId, customerId: appointments.customerId,
  reservedOperatorId: appointments.reservedOperatorId, proposedOperatorId: appointments.proposedOperatorId, updatedAt: appointments.updatedAt,
  customerNotes: appointments.customerNotes, adminNotes: appointments.adminNotes, changeRequest: appointments.changeRequest,
  coatKnotsToday: appointments.coatKnotsToday, coatSheddingToday: appointments.coatSheddingToday,
  specialRequests: appointments.specialRequests,
  durationNeedsReview: appointments.durationNeedsReview,
  requestedServiceIds:appointments.requestedServiceIds,alternativeAvailability:appointments.alternativeAvailability,
  servicePriceSnapshot:appointments.servicePriceSnapshot,
  privacyAcknowledgedAt:appointments.privacyAcknowledgedAt,privacyVersion:appointments.privacyVersion,
  estimatedPriceCents: appointments.estimatedPriceCents, finalPriceCents: appointments.finalPriceCents, paymentMode: appointments.paymentMode,
  depositCents: appointments.depositCents, proposedStartAt: appointments.proposedStartAt, allowOverlap: appointments.allowOverlap, createdAt: appointments.createdAt,
  serviceName: services.name, dogName: dogs.name, dogSize: dogs.size, dogBreed: dogs.breed, dogAggressive: dogs.aggressive,
  customerName: sql<string>`${users.firstName} || ' ' || ${users.lastName}`, customerPhone: users.phone,
  operatorName: operators.name, operatorColor: operators.color,
};

function joined() {
  return db.select(baseSelect).from(appointments)
    .innerJoin(services, eq(services.id, appointments.serviceId))
    .innerJoin(dogs, eq(dogs.id, appointments.dogId))
    .innerJoin(users, eq(users.id, appointments.customerId))
    .leftJoin(operators, eq(operators.id, appointments.operatorId));
}

/** Agenda: appuntamenti in un intervallo (giorno/settimana/mese), filtrabile per operatore. */
r.get("/appointments", requirePerm("agenda_view"), h(async (req, res) => {
  const q = z.object({ from: zDay, to: zDay, operatorId: z.coerce.number().int().optional(), all: z.string().optional() }).parse(req.query);
  const from = romeToDate(q.from, "00:00"), to = romeToDate(addDays(q.to, 1), "00:00");
  if (to.getTime() - from.getTime() > 1000 * 3600 * 24 * 45) throw new HttpError(400, "Intervallo troppo ampio");
  const conds = [gte(planningStartAt, from), lt(planningStartAt, to)];
  // un operatore senza permessi estesi vede solo la propria agenda
  if (req.user!.role === "operator" && !(req.user!.permissions || []).some((p) => p === "richieste" || p === "agenda_edit")) {
    const [me] = await db.select().from(operators).where(eq(operators.userId, req.user!.id));
    conds.push(eq(appointments.operatorId, me?.id ?? -1));
  } else if (q.operatorId) {
    const workForOperator = db.select({ appointmentId: appointmentWorkSteps.appointmentId }).from(appointmentWorkSteps)
      .where(eq(appointmentWorkSteps.operatorId, q.operatorId));
    const operatorFilter = or(eq(planningOperatorId, q.operatorId), inArray(appointments.id, workForOperator));
    if (operatorFilter) conds.push(operatorFilter);
  }
  if (!q.all) conds.push(inArray(appointments.status, ["richiesta", "in_valutazione", "proposta", "confermata", "attesa_pagamento", "completata", "assente"]));
  const rows = await joined().where(and(...conds)).orderBy(asc(planningStartAt));
  const ids = rows.map((row) => row.id);
  const steps = ids.length ? await db.select({
    step: appointmentWorkSteps, serviceName: services.name, operatorName: operators.name, operatorColor: operators.color, resourceName: resources.name,
  }).from(appointmentWorkSteps).innerJoin(services, eq(services.id, appointmentWorkSteps.serviceId))
    .leftJoin(operators, eq(operators.id, appointmentWorkSteps.operatorId)).leftJoin(resources, eq(resources.id, appointmentWorkSteps.resourceId))
    .where(inArray(appointmentWorkSteps.appointmentId, ids)).orderBy(asc(appointmentWorkSteps.sortOrder)) : [];
  res.json(rows.map(row => {
    const workSteps = steps.filter((x) => x.step.appointmentId === row.id)
      .map((x) => ({ ...x.step, serviceName: x.serviceName, operatorName: x.operatorName, operatorColor: x.operatorColor, resourceName: x.resourceName }));
    return {
      ...row,
      serviceName: row.servicePriceSnapshot?.map((s: any) => s.name).filter(Boolean).join(", ") || row.serviceName,
      operatorName: row.operatorName || [...new Set(workSteps.map((step) => step.operatorName).filter(Boolean))].join(" → "),
      workSteps,
    };
  }));
}));

/** Note e blocchi visibili nel planning, con intervalli espressi nell'ora locale di Roma. */
r.get("/agenda-entries", requirePerm("agenda_view"), h(async (req, res) => {
  const q = z.object({ from: zDay, to: zDay }).parse(req.query);
  const from = romeToDate(q.from, "00:00");
  const to = romeToDate(addDays(q.to, 1), "00:00");
  const rows = await db.select({
    entry: agendaEntries, operatorName: operators.name, resourceName: resources.name,
  }).from(agendaEntries).leftJoin(operators, eq(operators.id, agendaEntries.operatorId))
    .leftJoin(resources, eq(resources.id, agendaEntries.resourceId))
    .where(and(lt(agendaEntries.startAt, to), gte(agendaEntries.endAt, from)))
    .orderBy(asc(agendaEntries.startAt));
  res.json(rows.map((x) => ({ ...x.entry, operatorName: x.operatorName, resourceName: x.resourceName })));
}));

const agendaEntrySchema = z.object({
  kind: z.enum(["nota", "blocco"]), title: z.string().trim().min(1).max(120), notes: zOptStr(2000),
  operatorId: z.number().int().positive().nullable().optional(), resourceId: z.number().int().positive().nullable().optional(),
  date: zDay, startTime: zTime, endTime: zTime, blocksAvailability: z.boolean().default(false),
});

r.post("/agenda-entries", requirePerm("agenda_edit"), h(async (req, res) => {
  const d = agendaEntrySchema.parse(req.body);
  if (d.endTime <= d.startTime) throw new HttpError(400, "L’orario di fine deve essere successivo all’inizio.");
  const block = d.kind === "blocco";
  const [entry] = await db.insert(agendaEntries).values({
    kind: d.kind, title: d.title, notes: d.notes || null,
    operatorId: d.operatorId || null, resourceId: d.resourceId || null,
    startAt: romeToDate(d.date, d.startTime), endAt: romeToDate(d.date, d.endTime),
    blocksAvailability: block || d.blocksAvailability, createdBy: req.user!.id,
  }).returning();
  await audit(req, block ? "agenda_block_create" : "agenda_note_create", "agenda_entry", entry.id, d);
  res.status(201).json(entry);
}));

r.patch("/agenda-entries/:id", requirePerm("agenda_edit"), h(async (req, res) => {
  const eid = id(req.params.id);
  const d = agendaEntrySchema.partial().parse(req.body);
  const [before] = await db.select().from(agendaEntries).where(eq(agendaEntries.id, eid));
  if (!before) throw new HttpError(404, "Voce di agenda non trovata.");
  if (!!d.date !== !!d.startTime || !!d.date !== !!d.endTime) throw new HttpError(400, "Per cambiare l'orario indica data, inizio e fine.");
  if (d.endTime && d.startTime && d.endTime <= d.startTime) throw new HttpError(400, "L’orario di fine deve essere successivo all’inizio.");
  const patch: any = { ...d, updatedAt: new Date() };
  if (d.kind === "blocco") patch.blocksAvailability = true;
  if (d.date && d.startTime && d.endTime) {
    patch.startAt = romeToDate(d.date, d.startTime);
    patch.endAt = romeToDate(d.date, d.endTime);
    delete patch.date; delete patch.startTime; delete patch.endTime;
  }
  const [entry] = await db.update(agendaEntries).set(patch).where(eq(agendaEntries.id, eid)).returning();
  await audit(req, "agenda_entry_update", "agenda_entry", eid, d);
  res.json(entry);
}));

r.delete("/agenda-entries/:id", requirePerm("agenda_edit"), h(async (req, res) => {
  const eid = id(req.params.id);
  const [entry] = await db.delete(agendaEntries).where(eq(agendaEntries.id, eid)).returning();
  if (!entry) throw new HttpError(404, "Voce di agenda non trovata.");
  await audit(req, "agenda_entry_delete", "agenda_entry", eid, { kind: entry.kind });
  res.json({ ok: true });
}));

/** Coda richieste da gestire */
r.get("/requests", requirePerm("richieste"), h(async (req, res) => {
  const status = String(req.query.status || "aperte");
  const cond = status === "aperte"
    ? or(inArray(appointments.status, ["richiesta", "in_valutazione", "proposta", "attesa_pagamento"]), isNotNull(appointments.changeRequest))
    : eq(appointments.status, status as any);
  const rows = await joined().where(cond).orderBy(asc(appointments.startAt)).limit(200);
  const ids = rows.map((row) => row.id);
  const steps = ids.length ? await db.select({
    step: appointmentWorkSteps, serviceName: services.name, operatorName: operators.name, resourceName: resources.name,
  }).from(appointmentWorkSteps).innerJoin(services, eq(services.id, appointmentWorkSteps.serviceId))
    .leftJoin(operators, eq(operators.id, appointmentWorkSteps.operatorId)).leftJoin(resources, eq(resources.id, appointmentWorkSteps.resourceId))
    .where(inArray(appointmentWorkSteps.appointmentId, ids)).orderBy(asc(appointmentWorkSteps.sortOrder)) : [];
  res.json(rows.map((row) => {
    const workSteps = steps.filter((item) => item.step.appointmentId === row.id)
      .map((item) => ({ ...item.step, serviceName: item.serviceName, operatorName: item.operatorName, resourceName: item.resourceName }));
    return {
      ...row, serviceName: row.servicePriceSnapshot?.map((s: any) => s.name).filter(Boolean).join(", ") || row.serviceName,
      operatorName: row.operatorName || [...new Set(workSteps.map((step) => step.operatorName).filter(Boolean))].join(" → "), workSteps,
    };
  }));
}));

/** Ospiti: archivio separato, nessun account o scheda appuntamento fittizia. */
r.get("/guest-requests",requirePerm("richieste"),h(async(req,res)=>{
  res.status(410).json({ error: "Il percorso ospite è disattivato. I dati precedenti sono conservati nell’archivio storico del CRM." });
}));

r.get("/guest-bookings/:id",requirePerm("richieste","clienti"),h(async(req,res)=>{
  const gid=id(req.params.id);
  const [row]=await db.select({booking:guestBookings,customer:guestCustomers,dog:guestDogs,serviceName:services.name,operatorName:operators.name})
    .from(guestBookings).leftJoin(guestCustomers,eq(guestCustomers.id,guestBookings.guestCustomerId))
    .leftJoin(guestDogs,eq(guestDogs.id,guestBookings.guestDogId))
    .innerJoin(services,eq(services.id,guestBookings.serviceId))
    .leftJoin(operators,eq(operators.id,guestBookings.operatorId)).where(eq(guestBookings.id,gid));
  if(!row) throw new HttpError(404,"Richiesta ospite non trovata.");
  const serviceNames=row.booking.servicePriceSnapshot?.length?row.booking.servicePriceSnapshot.map((s:any)=>({name:s.name})):
    row.booking.requestedServiceIds.length?await db.select({id:services.id,name:services.name}).from(services).where(inArray(services.id,row.booking.requestedServiceIds)):[];
  const events=await db.select().from(guestBookingEvents).where(eq(guestBookingEvents.bookingId,gid)).orderBy(asc(guestBookingEvents.id));
  res.json({...row,serviceNames:serviceNames.map(s=>s.name),events});
}));

r.get("/guest-bookings/:id/photo",requirePerm("richieste","clienti"),h(async(req,res)=>{
  const [photo]=await db.select({storageKey:appointmentPhotos.storageKey}).from(appointmentPhotos).where(eq(appointmentPhotos.guestBookingId,id(req.params.id)));
  const data=photo?await readStored(photo.storageKey):null;
  if(!data) throw new HttpError(404,"Foto non disponibile.");
  res.set({"Content-Type":"image/webp","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}).send(data);
}));

r.post("/guest-bookings/:id/action", requirePerm("richieste"), (_req, res) => {
  res.status(410).json({ error: "Le richieste ospite sono archiviate e non sono più gestibili. Il cliente deve registrarsi e inviare una nuova richiesta." });
});

r.get("/appointments/:id/photo",requirePerm("richieste","clienti"),h(async(req,res)=>{
  const [photo]=await db.select({storageKey:appointmentPhotos.storageKey}).from(appointmentPhotos).where(eq(appointmentPhotos.appointmentId,id(req.params.id)));
  const data=photo?await readStored(photo.storageKey):null;
  if(!data) throw new HttpError(404,"Foto non disponibile.");
  res.set({"Content-Type":"image/webp","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}).send(data);
}));

r.get("/appointments/:id", requirePerm("agenda_view"), h(async (req, res) => {
  const aid = id(req.params.id);
  const [a] = await joined().where(eq(appointments.id, aid));
  if (!a) throw new HttpError(404, "Non trovato");
  const [events, pays, [dog], workSteps] = await Promise.all([
    db.select({ e: appointmentEvents, actor: sql<string>`${users.firstName} || ' ' || ${users.lastName}` }).from(appointmentEvents)
      .leftJoin(users, eq(users.id, appointmentEvents.actorId)).where(eq(appointmentEvents.appointmentId, aid)).orderBy(asc(appointmentEvents.id)),
    db.select().from(payments).where(eq(payments.appointmentId, aid)).orderBy(asc(payments.createdAt)),
    db.select().from(dogs).where(eq(dogs.id, a.dogId)),
    db.select({
      step: appointmentWorkSteps, serviceName: services.name, operatorName: operators.name, operatorColor: operators.color, resourceName: resources.name,
    }).from(appointmentWorkSteps).innerJoin(services, eq(services.id, appointmentWorkSteps.serviceId))
      .leftJoin(operators, eq(operators.id, appointmentWorkSteps.operatorId)).leftJoin(resources, eq(resources.id, appointmentWorkSteps.resourceId))
      .where(eq(appointmentWorkSteps.appointmentId, aid)).orderBy(asc(appointmentWorkSteps.sortOrder)),
  ]);
  const [extra] = await db.select({ treatmentNotes: appointments.treatmentNotes, cancelReason: appointments.cancelReason, cancelledAt: appointments.cancelledAt, cancelledBy: appointments.cancelledBy, lateCancel: appointments.lateCancel })
    .from(appointments).where(eq(appointments.id, aid));
  const requestedIds=a.requestedServiceIds?.length?a.requestedServiceIds:[a.serviceId];
  const requestedServices=a.servicePriceSnapshot?.length?a.servicePriceSnapshot.map((s:any)=>({...s,id:s.serviceId})):
    await db.select({id:services.id,name:services.name}).from(services).where(inArray(services.id,requestedIds));
  res.json({ ...a, ...extra, requestedServices, dog, workSteps: workSteps.map((x) => ({ ...x.step, serviceName: x.serviceName, operatorName: x.operatorName, operatorColor: x.operatorColor, resourceName: x.resourceName })), events: events.map((x) => ({ ...x.e, actor: x.actor })), payments: pays, paidCents: await paidTotal(aid) });
}));

async function assertResourceFree(tx: any, resourceId: number, startAt: Date, endAt: Date, excludeAppointmentId: number) {
  try {
    await assertResourceSlotFree(tx, resourceId, startAt, endAt, excludeAppointmentId);
  } catch (error: any) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(409, error?.message || "La postazione non è disponibile.");
  }
}

async function lockAssignedSlots(tx: any, phases: Array<{ operatorId?: number | null; resourceId?: number | null; startAt: Date }>) {
  const operatorLocks = [...new Map(phases.filter((phase) => phase.operatorId).map((phase) => {
    const day = dateToRome(phase.startAt).day;
    return [`${day}:${phase.operatorId}`, { id: phase.operatorId!, day }];
  })).values()].sort((a, b) => a.day.localeCompare(b.day) || a.id - b.id);
  const resourceLocks = [...new Map(phases.filter((phase) => phase.resourceId).map((phase) => {
    const day = dateToRome(phase.startAt).day;
    return [`${day}:${phase.resourceId}`, { id: phase.resourceId!, day }];
  })).values()].sort((a, b) => a.day.localeCompare(b.day) || a.id - b.id);
  for (const lock of operatorLocks) await lockOperatorDay(tx, lock.id, lock.day);
  for (const lock of resourceLocks) await lockResourceDay(tx, lock.id, lock.day);
}

/** Imposta le fasi sequenziali di un appuntamento e verifica competenze, turni, assenze e risorse. */
r.put("/appointments/:id/work-steps", requirePerm("agenda_edit"), h(async (req, res) => {
  const aid = id(req.params.id);
  const items = z.array(z.object({
    serviceId: z.number().int().positive(), operatorId: z.number().int().positive().nullable().optional(),
    resourceId: z.number().int().positive().nullable().optional(), durationMin: z.number().int().min(5).max(600),
    priceCents: z.number().int().min(0).nullable().optional(),
  })).min(1).max(20).parse(req.body.steps);
  const totalMin = items.reduce((sum, item) => sum + item.durationMin, 0);
  if (totalMin > 600) throw new HttpError(400, "La durata complessiva supera il limite consentito.");
  const result = await db.transaction(async (tx) => {
    const [appointment] = await tx.select().from(appointments).where(eq(appointments.id, aid)).for("update");
    if (!appointment) throw new HttpError(404, "Appuntamento non trovato.");
    if (["completata", "annullata", "rifiutata", "assente"].includes(appointment.status)) throw new HttpError(400, "Non puoi modificare le fasi di un appuntamento chiuso.");
    const start = appointment.startAt;
    const scheduled = sequenceWorkSteps(start, items);
    await lockAssignedSlots(tx, scheduled);
    const rows: any[] = [];
    const priceSnapshot: any[] = [];
    for (const phase of scheduled) {
      const item = phase;
      const sortOrder = phase.sortOrder;
      const operatorId = item.operatorId ?? null;
      const resourceId = item.resourceId ?? null;
      if (!operatorId && !resourceId) throw new HttpError(400, "Ogni fase deve avere un operatore o una postazione.");
      const [service] = await tx.select().from(services).where(eq(services.id, item.serviceId));
      if (!service || !service.active) throw new HttpError(400, "Una delle prestazioni selezionate non è attiva.");
      priceSnapshot.push({
        serviceId: service.id, name: service.name, category: service.category, species: service.species,
        pricingType: service.pricingType, priceCents: item.priceCents ?? null, priceMaxCents: null,
        percentageBasisPoints: null, durationMin: item.durationMin, priceRuleId: null,
        size: null, coatType: null, coatLength: null, priceFrom: false, supplements: [],
      });
      const phaseStart = phase.startAt;
      const end = phase.endAt;
      if (dateToRome(phaseStart).day !== dateToRome(new Date(end.getTime() - 1)).day) throw new HttpError(400, "Le fasi devono restare nella stessa giornata.");
      if (operatorId) {
        const [link] = await tx.select({ operatorId: operatorServices.operatorId }).from(operatorServices)
          .innerJoin(operators, eq(operators.id, operatorServices.operatorId))
          .where(and(eq(operatorServices.operatorId, operatorId), eq(operatorServices.serviceId, item.serviceId), eq(operators.active, true)));
        if (!link) throw new HttpError(400, `${service.name}: l’operatore scelto non è abilitato a questa prestazione.`);
        await assertSlotFree(tx, operatorId, phaseStart, item.durationMin, aid);
      }
      if (resourceId) {
        const [resource] = await tx.select().from(resources).where(and(eq(resources.id, resourceId), eq(resources.active, true)));
        if (!resource) throw new HttpError(400, "La postazione selezionata non è attiva.");
        await assertResourceFree(tx, resourceId, phaseStart, end, aid);
      }
      rows.push({ appointmentId: aid, sortOrder, serviceId: item.serviceId, operatorId, resourceId, startAt: phaseStart, endAt: end,
        durationMin: item.durationMin, priceCents: item.priceCents ?? null, serviceNameSnapshot: service.name });
    }
    await tx.delete(appointmentWorkSteps).where(eq(appointmentWorkSteps.appointmentId, aid));
    await tx.insert(appointmentWorkSteps).values(rows);
    const totalPrice = items.every((x) => x.priceCents != null) ? items.reduce((sum, x) => sum + (x.priceCents || 0), 0) : null;
    const [updated] = await tx.update(appointments).set({
      serviceId: items[0].serviceId, requestedServiceIds: [...new Set(items.map((x) => x.serviceId))],
      operatorId: null, reservedOperatorId: null, resourceId: null,
      startAt: start, endAt: new Date(start.getTime() + totalMin * 60_000), durationMin: totalMin,
      estimatedPriceCents: totalPrice, finalPriceCents: totalPrice, servicePriceSnapshot: priceSnapshot,
      updatedAt: new Date(),
    }).where(eq(appointments.id, aid)).returning();
    await logEvent(tx, aid, req.user!.id, "fasi_lavoro_aggiornate", appointment.status, appointment.status, { count: rows.length, durationMin: totalMin });
    return updated;
  });
  await audit(req, "appointment_work_steps_update", "appointment", aid, { count: items.length });
  res.json(result);
}));

const actionSchema = z.object({
  action: z.enum(["valuta", "conferma", "rifiuta", "proponi", "richiedi_pagamento", "completa", "assente", "annulla"]),
  reason: zOptStr(1000),
  date: zDay.optional(), time: zTime.optional(),
  operatorId: z.number().int().positive().nullable().optional(),
  durationMin: z.number().int().min(5).max(600).optional(),
  finalPriceCents: z.number().int().min(0).nullable().optional(),
  paymentMode: z.enum(["nessuno", "acconto", "saldo", "negozio"]).optional(),
  depositCents: z.number().int().min(0).nullable().optional(),
  force: z.boolean().optional(),
  treatmentNotes: zOptStr(4000),
  expectedUpdatedAt: z.string().datetime().optional(),
});

r.post("/appointments/:id/action", requirePerm("richieste"), h(async (req, res) => {
  const d = actionSchema.parse(req.body);
  const startAt = d.date && d.time ? romeToDate(d.date, d.time) : undefined;
  const u = await applyAction(id(req.params.id), { id: req.user!.id, role: req.user!.role }, { ...d, startAt });
  await audit(req, "appointment_" + d.action, "appointment", u.id, d);
  res.json(u);
}));

/** Modifica diretta (operatore, orario, durata, prezzo, note) con controllo turni/sovrapposizioni. */
r.patch("/appointments/:id", requirePerm("agenda_edit"), h(async (req, res) => {
  const aid = id(req.params.id);
  const d = z.object({
    date: zDay.optional(), time: zTime.optional(), operatorId: z.number().int().positive().optional(),
    durationMin: z.number().int().min(5).max(600).optional(), finalPriceCents: z.number().int().min(0).nullable().optional(),
    estimatedPriceCents: z.number().int().min(0).nullable().optional(), adminNotes: zOptStr(4000), treatmentNotes: zOptStr(4000), paymentMode: z.enum(["nessuno", "acconto", "saldo", "negozio"]).optional(),
    depositCents: z.number().int().min(0).nullable().optional(), clearChangeRequest: z.boolean().optional(), force: z.boolean().optional(),
    expectedUpdatedAt: z.string().datetime().optional(),
  }).parse(req.body);
  if (!!d.date !== !!d.time) throw new HttpError(400, "Indica sia la data sia l’ora");
  if (d.force && req.user!.role !== "admin") throw new HttpError(403, "Solo l'amministratore può autorizzare sovrapposizioni");
  const out = await db.transaction(async (tx) => {
    const [a] = await tx.select().from(appointments).where(eq(appointments.id, aid)).for("update");
    if (!a) throw new HttpError(404, "Non trovato");
    if (d.expectedUpdatedAt && new Date(d.expectedUpdatedAt).getTime() !== a.updatedAt.getTime()) throw new HttpError(409, "L’appuntamento è stato aggiornato: riaprilo prima di riprovare.");
    const workSteps = await tx.select().from(appointmentWorkSteps).where(eq(appointmentWorkSteps.appointmentId, aid)).orderBy(asc(appointmentWorkSteps.sortOrder));
    const start = d.date && d.time ? romeToDate(d.date, d.time) : a.startAt;
    const op = d.operatorId ?? a.operatorId ?? a.reservedOperatorId;
    const dur = d.durationMin ?? a.durationMin;
    const timingChanged = start.getTime() !== a.startAt.getTime() || op !== (a.operatorId ?? a.reservedOperatorId) || dur !== a.durationMin;
    const active = ["richiesta", "in_valutazione", "proposta", "confermata", "attesa_pagamento"].includes(a.status);
    if (timingChanged && active) {
      if (a.status === "proposta") throw new HttpError(400, "Per cambiare una proposta usa «Proponi questo orario» o confermala esplicitamente.");
      if (workSteps.length) {
        if (d.operatorId !== undefined || (d.durationMin !== undefined && d.durationMin !== a.durationMin))
          throw new HttpError(400, "Questo appuntamento ha fasi sequenziali: modifica gli operatori e le durate dal riquadro «Fasi di lavorazione».");
        const delta = start.getTime() - a.startAt.getTime();
        const movedPhases = workSteps.map((phase) => ({ ...phase, startAt: new Date(phase.startAt.getTime() + delta), endAt: new Date(phase.endAt.getTime() + delta) }));
        if (delta) await lockAssignedSlots(tx, movedPhases);
        if (delta) for (const phase of movedPhases) {
          const phaseStart = phase.startAt;
          const phaseEnd = phase.endAt;
          if (dateToRome(phaseStart).day !== dateToRome(new Date(phaseEnd.getTime() - 1)).day) throw new HttpError(400, "Le fasi devono restare nella stessa giornata.");
          if (phase.operatorId) await assertSlotFree(tx, phase.operatorId, phaseStart, phase.durationMin, aid);
          if (phase.resourceId) await assertResourceFree(tx, phase.resourceId, phaseStart, phaseEnd, aid);
        }
        if (delta) for (const phase of movedPhases) {
          await tx.update(appointmentWorkSteps).set({ startAt: phase.startAt, endAt: phase.endAt }).where(eq(appointmentWorkSteps.id, phase.id));
        }
      }
      if (!workSteps.length) {
        if (!op) throw new HttpError(400, "Scegli un operatore abilitato per verificare l’orario");
        if (!(await compatibleOperatorsForServices(a.requestedServiceIds?.length ? a.requestedServiceIds : [a.serviceId], false, tx)).some((o: any) => o.id === op))
          throw new HttpError(400, "L’operatore deve essere abilitato a tutti i servizi richiesti");
        if (!d.force) await assertSlotFree(tx, op, start, dur, a.id);
      }
    }
    const patch: any = {
      startAt: start, endAt: new Date(start.getTime() + dur * 60_000), durationMin: dur, updatedAt: new Date(),
      // Moving an unconfirmed request must not silently assign or confirm it.
      ...(!a.operatorId && active
        ? { operatorId: null, reservedOperatorId: op }
        : { operatorId: a.operatorId ? op : null }),
      ...(start.getTime() !== a.startAt.getTime() ? { reminderSentAt: null } : {}),
      ...(d.force ? { allowOverlap: true } : {}),
    };
    for (const k of ["finalPriceCents", "estimatedPriceCents", "adminNotes", "treatmentNotes", "paymentMode", "depositCents"] as const) if (d[k] !== undefined) patch[k] = d[k];
    if (d.clearChangeRequest) patch.changeRequest = null;
    const [u] = await tx.update(appointments).set(patch).where(eq(appointments.id, aid)).returning();
    if (!u) throw new HttpError(409, "L’appuntamento è stato aggiornato: riaprilo prima di riprovare.");
    await logEvent(tx, aid, req.user!.id, "modifica", a.status, a.status, { ...d, startTimeChanged: start.getTime() !== a.startAt.getTime(), before: { startAt: a.startAt, operatorId: a.operatorId, durationMin: a.durationMin } });
    return { u, timingChanged, a };
  });
  if (out.timingChanged && ["confermata", "attesa_pagamento"].includes(out.u.status)) {
    const [c] = await db.select().from(users).where(eq(users.id, out.u.customerId));
    const [info] = await db.select({ dog: dogs.name, service: services.name, op: operators.name }).from(appointments).innerJoin(dogs, eq(dogs.id, appointments.dogId))
      .innerJoin(services, eq(services.id, appointments.serviceId)).leftJoin(operators, eq(operators.id, appointments.operatorId)).where(eq(appointments.id, aid));
    if (c) await notifyUser(c, { title: "Appuntamento modificato", body: `Il tuo appuntamento è stato spostato a ${fmtRome(out.u.startAt)}.`, url: "/account/appuntamenti",
      template: "appuntamento_modificato", vars: { cane: info?.dog, servizio: info?.service, data: fmtRome(out.u.startAt), operatore: info?.op ?? "" } });
  }
  if (out.u.status === "confermata" && out.timingChanged) await scheduleOneSignalReminder(aid);
  else if (out.timingChanged && out.a.status === "confermata") await cancelOneSignalAppointmentReminder(aid);
  await audit(req, "appointment_update", "appointment", aid, d);
  res.json(out.u);
}));

/** Inserimento manuale dal salone (telefono/WhatsApp/banco): nasce già confermato. */
r.post("/appointments", requirePerm("agenda_edit"), h(async (req, res) => {
  const d = z.object({
    customerId: z.number().int().positive(), dogId: z.number().int().positive(), serviceId: z.number().int().positive(),
    operatorId: z.number().int().positive().nullable().optional(), resourceId: z.number().int().positive().nullable().optional(),
    date: zDay, time: zTime, durationMin: z.number().int().min(5).max(600).optional(),
    finalPriceCents: z.number().int().min(0).nullable().optional(), adminNotes: zOptStr(4000), force: z.boolean().optional(), notify: z.boolean().optional(),
  }).parse(req.body);
  if (d.force && req.user!.role !== "admin") throw new HttpError(403, "Solo l'amministratore può autorizzare sovrapposizioni");
  if (!d.operatorId && !d.resourceId) throw new HttpError(400, "Scegli un operatore o una postazione.");
  const [dog] = await db.select().from(dogs).where(and(eq(dogs.id, d.dogId), eq(dogs.ownerId, d.customerId)));
  if (!dog) throw new HttpError(400, "Il cane non appartiene al cliente selezionato");
  const qt = await quote(d.serviceId, dog);
  const dur = d.durationMin ?? qt.durationMin;
  const start = romeToDate(d.date, d.time);
  const a = await db.transaction(async (tx) => {
    const end = new Date(start.getTime() + dur * 60_000);
    if (d.operatorId) {
      if (!(await compatibleOperatorsForServices([d.serviceId], false, tx)).some((o: any) => o.id === d.operatorId)) throw new HttpError(400, "L’operatore non è abilitato alla prestazione selezionata.");
      if (!d.force) await assertSlotFree(tx, d.operatorId, start, dur);
    }
    if (d.resourceId) {
      if (!d.force) await assertResourceFree(tx, d.resourceId, start, end, 0);
      const [resource] = await tx.select().from(resources).where(and(eq(resources.id, d.resourceId), eq(resources.active, true)));
      if (!resource) throw new HttpError(400, "La postazione selezionata non è attiva.");
    }
    const [x] = await tx.insert(appointments).values({
      customerId: d.customerId, dogId: d.dogId, serviceId: d.serviceId, operatorId: d.operatorId || null, resourceId: d.resourceId || null, startAt: start,
      endAt: end, durationMin: dur, status: "confermata", estimatedPriceCents: qt.estimatedPriceCents,
      finalPriceCents: d.finalPriceCents ?? null, adminNotes: d.adminNotes, allowOverlap: !!d.force, source: "salone", paymentMode: "negozio",
    }).returning();
    await logEvent(tx, x.id, req.user!.id, "creato_dal_salone", null, "confermata", { force: !!d.force });
    return x;
  });
  if (d.notify) {
    await notifyAppointmentConfirmed(a.id);
  }
  await scheduleOneSignalReminder(a.id);
  await audit(req, "appointment_create", "appointment", a.id, d);
  res.status(201).json(a);
}));

/** Slot liberi per un operatore (per inserimenti/spostamenti dal gestionale) */
r.get("/slots", requirePerm("agenda_view"), h(async (req, res) => {
  const q = z.object({ operatorId: z.coerce.number().int().optional(), serviceId: z.coerce.number().int().optional(), date: zDay, durationMin: z.coerce.number().int().min(5).max(600), excludeId: z.coerce.number().int().optional() }).parse(req.query);
  if (q.operatorId) return res.json({ [q.operatorId]: await operatorSlots(q.operatorId, q.date, q.durationMin, { excludeId: q.excludeId }) });
  if (q.serviceId) return res.json(await availability(q.serviceId, q.date, q.durationMin, null, false));
  throw new HttpError(400, "Indica operatore o servizio");
}));

/** Storico trattamenti (punto 15): ricerca e filtri su tutti i trattamenti eseguiti. */
r.get("/treatments", requirePerm("clienti", "agenda_view"), h(async (req, res) => {
  const q = z.object({
    dogId: z.coerce.number().int().optional(), customerId: z.coerce.number().int().optional(), serviceId: z.coerce.number().int().optional(),
    operatorId: z.coerce.number().int().optional(), from: zDay.optional(), to: zDay.optional(), q: z.string().max(80).optional(),
    page: z.coerce.number().int().min(1).default(1), format: z.enum(["xlsx", "pdf"]).optional(),
  }).parse(req.query);
  // Trattamenti eseguiti: completati, oppure già svolti e (anche in parte) incassati senza essere stati chiusi.
  const paidSql = sql`exists (select 1 from payments p where p.appointment_id = ${appointments.id} and p.status = 'pagato' and p.kind <> 'rimborso')`;
  const conds: any[] = [or(eq(appointments.status, "completata"),
    and(inArray(appointments.status, ["confermata", "attesa_pagamento"]), lt(appointments.startAt, new Date()), paidSql))];
  if (q.dogId) conds.push(eq(appointments.dogId, q.dogId));
  if (q.customerId) conds.push(eq(appointments.customerId, q.customerId));
  if (q.serviceId) conds.push(eq(appointments.serviceId, q.serviceId));
  if (q.operatorId) conds.push(eq(appointments.operatorId, q.operatorId));
  if (q.from) conds.push(gte(appointments.startAt, romeToDate(q.from, "00:00")));
  if (q.to) conds.push(lt(appointments.startAt, romeToDate(addDays(q.to, 1), "00:00")));
  if (q.q) conds.push(sql`(${dogs.name} ilike ${"%" + q.q + "%"} or ${users.lastName} ilike ${"%" + q.q + "%"} or ${appointments.treatmentNotes} ilike ${"%" + q.q + "%"})`);
  const rows = await db.select({
    ...baseSelect, treatmentNotes: appointments.treatmentNotes,
    paidCents: sql<number>`(select coalesce(sum(case when p.kind='rimborso' then -p.amount_cents else p.amount_cents end),0) from payments p where p.appointment_id = ${appointments.id} and p.status='pagato')::int`,
    payMethods: sql<string>`(select string_agg(distinct p.method, ', ') from payments p where p.appointment_id = ${appointments.id} and p.status='pagato')`,
  }).from(appointments).innerJoin(services, eq(services.id, appointments.serviceId)).innerJoin(dogs, eq(dogs.id, appointments.dogId))
    .innerJoin(users, eq(users.id, appointments.customerId)).leftJoin(operators, eq(operators.id, appointments.operatorId))
    .where(and(...conds)).orderBy(desc(appointments.startAt)).limit(q.format ? 5000 : 50).offset(q.format ? 0 : (q.page - 1) * 50);
  // Pensione casalinga: soggiorni conclusi o incassati, nello stesso storico (senza filtri servizio/operatore).
  if (!q.serviceId && !q.operatorId && (q.format || q.page === 1)) {
    const bConds = [sql`(b.status = 'completata' or (b.status in ('confermata','in_corso') and exists (select 1 from payments p where p.boarding_id = b.id and p.status = 'pagato' and p.kind <> 'rimborso')))`];
    if (q.dogId) bConds.push(sql`b.dog_id = ${q.dogId}`);
    if (q.customerId) bConds.push(sql`b.customer_id = ${q.customerId}`);
    if (q.from) bConds.push(sql`b.end_date >= ${q.from}`);
    if (q.to) bConds.push(sql`b.start_date <= ${q.to}`);
    if (q.q) bConds.push(sql`(d.name ilike ${"%" + q.q + "%"} or u.last_name ilike ${"%" + q.q + "%"} or b.admin_notes ilike ${"%" + q.q + "%"})`);
    const stays = (await db.execute(sql`select b.id, b.status, b.start_date, b.end_date, coalesce(b.actual_check_in_at, b.planned_check_in_at) as check_in,
        b.price_cents, b.admin_notes, b.dog_id, b.customer_id, d.name as dog_name, u.first_name || ' ' || u.last_name as customer_name,
        coalesce((select sum(case when p.kind='rimborso' then -p.amount_cents else p.amount_cents end) from payments p where p.boarding_id = b.id and p.status='pagato'),0)::int as paid,
        (select string_agg(distinct p.method, ', ') from payments p where p.boarding_id = b.id and p.status='pagato') as methods
      from boarding_requests b join dogs d on d.id = b.dog_id join users u on u.id = b.customer_id
      where ${sql.join(bConds, sql` and `)} order by b.start_date desc limit ${q.format ? 5000 : 50}`)).rows as any[];
    const nights = (b: any) => Math.max(1, Math.round((new Date(b.end_date).getTime() - new Date(b.start_date).getTime()) / 86_400_000));
    const boardingRows = stays.map((b) => ({
      id: `pensione-${b.id}`, kind: "pensione", boardingId: b.id, startAt: b.check_in ? new Date(b.check_in) : romeToDate(String(b.start_date).slice(0, 10), "09:00"),
      dogId: b.dog_id, customerId: b.customer_id, dogName: b.dog_name, customerName: b.customer_name,
      serviceName: `Pensione casalinga · ${nights(b)} ${nights(b) === 1 ? "notte" : "notti"}${b.status === "completata" ? "" : " (in corso)"}`,
      operatorName: null, durationMin: null, finalPriceCents: b.price_cents, estimatedPriceCents: b.price_cents,
      paidCents: Number(b.paid), payMethods: b.methods, treatmentNotes: b.admin_notes,
    }));
    rows.push(...(boardingRows as any[]));
    rows.sort((a: any, b: any) => new Date(b.startAt).getTime() - new Date(a.startAt).getTime());
  }
  if (q.format) {
    const { sendXlsx, sendPdf } = await import("../../services/exporter");
    const sheet = { name: "Storico trattamenti", columns: [
      { key: "data", label: "Data", width: 14 }, { key: "dogName", label: "Cane", width: 12 }, { key: "customerName", label: "Cliente", width: 16 }, { key: "serviceName", label: "Servizio", width: 18 },
      { key: "operatorName", label: "Operatore", width: 11 }, { key: "durationMin", label: "Min", width: 6 }, { key: "finalPriceCents", label: "Prezzo", money: true, width: 9 },
      { key: "paidCents", label: "Pagato", money: true, width: 9 }, { key: "treatmentNotes", label: "Note", width: 24 }], rows: rows.map((r) => ({ ...r, data: fmtRome(r.startAt) })) };
    return q.format === "xlsx" ? sendXlsx(res, "storico-trattamenti", [sheet as any]) : sendPdf(res, "storico-trattamenti", "Storico trattamenti", `Estratto del ${new Date().toLocaleDateString("it-IT")}`, [sheet as any]);
  }
  res.json(rows);
}));

/** Storico cancellazioni e assenze con motivi (punto 23). */
r.get("/cancellations", requirePerm("richieste", "statistiche"), h(async (req, res) => {
  const q = z.object({ from: zDay, to: zDay }).parse(req.query);
  res.json(await joined().where(and(inArray(appointments.status, ["annullata", "assente", "rifiutata"]),
    gte(appointments.startAt, romeToDate(q.from, "00:00")), lt(appointments.startAt, romeToDate(addDays(q.to, 1), "00:00"))))
    .orderBy(desc(appointments.startAt)).limit(500).then(async (rows) => {
      const ids = rows.map((r) => r.id);
      const extra = ids.length ? await db.select({ id: appointments.id, cancelReason: appointments.cancelReason, cancelledBy: appointments.cancelledBy, cancelledAt: appointments.cancelledAt, lateCancel: appointments.lateCancel }).from(appointments).where(inArray(appointments.id, ids)) : [];
      return rows.map((r) => ({ ...r, ...extra.find((e) => e.id === r.id) }));
    }));
}));

export default r;
