import { normalizeSpecialRequests, formatSpecialRequest, type SpecialRequestRecord } from "../../shared/special-requests";
import { and, eq, sql, desc } from "drizzle-orm";
import { db } from "../db";
import { appointments, appointmentEvents, appointmentPhotos, appointmentWorkSteps, resources, dogPhotos, dogs, operators, services, users, payments, customerConsents, boardingRequests, boardingEvents, type Appointment, type AppointmentStatus, type Dog } from "../../shared/schema";
import { assertResourceSlotFree, assertSlotFree, lockOperatorDay, lockResourceDay, operatorSlots, operatorAvailabilityWindow, operatorCanDo, quote, compatibleOperators, compatibleOperatorsForServices, SlotError } from "./availability";
import { getSettings } from "./settings";
import { notifyUser, notifyStaff, pushUserNotification } from "./notify";
import { cancelOneSignalAppointmentReminder, scheduleOneSignalReminder } from "./onesignal";
import { kickQueue } from "./email";
import { awardForAmount } from "./loyalty";
import { dateToRome, fmtRome, romeToDate, todayRome, addDays } from "../time";
import { withinDeadline } from "../logic";
import { euro } from "../../shared/constants";
import { STATUS_LABELS } from "../../shared/constants";
import { HttpError } from "../util";
import { recordConsent } from "./consents";
import type { Request } from "express";
import type { z } from "zod";
import { appointmentRequestSchema, bookingServiceIds, customerDogSchema } from "../../shared/customer-booking";
import { notifyAppointmentConfirmed } from "./appointment-mail";
import { paidAmountFor } from "./accounting";
import { assignSequentialOperators, sequenceWorkSteps } from "../../shared/agenda-workflow";

export async function logEvent(tx: any, appointmentId: number, actorId: number | null, action: string, from: string | null, to: string | null, data: Record<string, unknown> = {}) {
  await tx.insert(appointmentEvents).values({ appointmentId, actorId, action, fromStatus: from, toStatus: to, data });
}

/** Richiesta di prenotazione del cliente: NON è mai una prenotazione definitiva. */
export async function quoteServices(serviceIds: number[], dog?: Pick<Dog, "size" | "coatKnots" | "coatShedding" | "aggressive"> & Partial<Pick<Dog, "species" | "coatType" | "coatLength">> | null, tx: any = db) {
  const catalog = await tx.select().from(services);
  let ids: number[];
  try { ids = bookingServiceIds(serviceIds, catalog, dog?.coatLength); }
  catch (error: any) { throw new HttpError(400, error.message); }
  if (!ids.length || ids.length > 10 || ids.length !== serviceIds.length) throw new HttpError(400, "Seleziona da uno a dieci servizi diversi");
  const quotes = await Promise.all(ids.map((serviceId) => quote(serviceId, dog, tx)));
  if (dog?.species && quotes.some((q) => q.service.species !== "entrambi" && q.service.species !== dog.species)) {
    throw new HttpError(400, "Uno dei servizi selezionati non è previsto per la specie dell’animale");
  }
  if (quotes.some((q) => !q.service.bookable || !q.service.visible)) throw new HttpError(400, "Uno dei servizi selezionati non è prenotabile online");
  const [operators, operatorsByService] = await Promise.all([
    compatibleOperatorsForServices(ids, true, tx),
    Promise.all(ids.map(async (serviceId) => (await compatibleOperatorsForServices([serviceId], true, tx)).map((op: any) => op.id))),
  ]);
  const unavailable = ids.filter((_, i) => !operatorsByService[i].length);
  if (unavailable.length) throw new HttpError(409, "Nessun operatore è abilitato a una delle prestazioni selezionate.");
  return {
    serviceIds: ids,
    services: quotes.map((q) => q.service),
    servicePriceSnapshot: quotes.map((q) => q.priceSnapshot),
    durationMin: quotes.reduce((n, q) => n + q.durationMin, 0),
    estimatedPriceCents: quotes.some((q) => q.estimatedPriceCents == null) ? null : quotes.reduce((n, q) => n + (q.estimatedPriceCents || 0), 0),
    supplements: quotes.flatMap((q) => q.supplements),
    operators,
    operatorsByService,
    stepQuotes: quotes.map((q) => ({ serviceId: q.service.id, serviceName: q.service.name, durationMin: q.durationMin, priceCents: q.estimatedPriceCents })),
  };
}

type BookingPlan = Array<{ serviceId: number; serviceName: string; durationMin: number; priceCents: number | null; operatorId: number; startAt: Date; endAt: Date }>;

async function findSequentialBookingPlan(
  tx: any,
  qt: Awaited<ReturnType<typeof quoteServices>>,
  startAt: Date,
  preferredOperatorId?: number | null,
  lockAndRecheck = false,
): Promise<BookingPlan | null> {
  const { day } = dateToRome(startAt);
  const candidates = qt.operatorsByService.map((ids: number[]) => preferredOperatorId ? ids.filter((id) => id === preferredOperatorId) : [...ids].sort((a, b) => a - b));
  if (candidates.some((ids) => !ids.length)) return null;
  const operatorIds = [...new Set(candidates.flat())];
  if (lockAndRecheck) for (const operatorId of operatorIds.sort((a, b) => a - b)) await lockOperatorDay(tx, operatorId, day);
  const windows = new Map<number, Awaited<ReturnType<typeof operatorAvailabilityWindow>>>();
  await Promise.all(operatorIds.map(async (operatorId) => windows.set(operatorId, await operatorAvailabilityWindow(operatorId, day, tx))));
  const search = async (index: number, cursor: Date, plan: BookingPlan): Promise<BookingPlan | null> => {
    if (index === qt.stepQuotes.length) return plan;
    const step = qt.stepQuotes[index];
    for (const operatorId of candidates[index]) {
      if (!windows.get(operatorId)?.canFit(cursor, step.durationMin)) continue;
      if (lockAndRecheck) {
        try { await assertSlotFree(tx, operatorId, cursor, step.durationMin); }
        catch (error) { if (error instanceof SlotError) continue; throw error; }
      }
      const endAt = new Date(cursor.getTime() + step.durationMin * 60_000);
      const result = await search(index + 1, endAt, [...plan, { ...step, operatorId, startAt: cursor, endAt }]);
      if (result) return result;
    }
    return null;
  };
  return search(0, startAt, []);
}

export async function bookingAvailability(customerId: number, dogId: number, serviceIds: number[], date: string, preferredOperatorId?: number) {
  const [dog] = await db.select().from(dogs).where(and(eq(dogs.id, dogId), eq(dogs.ownerId, customerId), eq(dogs.archived, false)));
  if (!dog) throw new HttpError(404, "Cane non trovato");
  const qt = await quoteServices(serviceIds, { ...dog, coatKnots: false, coatShedding: false });
  const settings = await getSettings();
  if (preferredOperatorId && !settings.booking.allowCustomerOperatorChoice) throw new HttpError(400, "La scelta dell’operatore non è attiva.");
  if (preferredOperatorId && !qt.operators.some((op: any) => op.id === preferredOperatorId)) throw new HttpError(400, "L’operatore non è abilitato a tutti i servizi richiesti.");
  const earliest = Date.now() + settings.booking.minNoticeHours * 3_600_000;
  const times = new Set<string>();
  const operatorsBySlot: Record<string, number[]> = {};
  if (date >= todayRome() && date <= addDays(todayRome(), settings.booking.maxDaysAhead)) {
    const firstOperators = preferredOperatorId
      ? qt.operatorsByService[0].filter((id: number) => id === preferredOperatorId)
      : qt.operatorsByService[0];
    const starts = new Set<string>();
    for (const operatorId of firstOperators) for (const time of await operatorSlots(operatorId, date, qt.stepQuotes[0].durationMin)) starts.add(time);
    const windows = new Map<number, Awaited<ReturnType<typeof operatorAvailabilityWindow>>>();
    const allCandidates = preferredOperatorId ? [preferredOperatorId] : [...new Set(qt.operatorsByService.flat())];
    await Promise.all(allCandidates.map(async (operatorId) => windows.set(operatorId, await operatorAvailabilityWindow(operatorId, date))));
    for (const time of starts) {
      const startAt = romeToDate(date, time);
      if (startAt.getTime() < earliest) continue;
      const candidatesByStep = qt.operatorsByService.map((ids: number[]) => preferredOperatorId ? ids.filter((id) => id === preferredOperatorId) : ids);
      const plan = assignSequentialOperators(startAt, qt.stepQuotes, candidatesByStep, (operatorId, phaseStart, durationMin) =>
        !!windows.get(operatorId)?.canFit(phaseStart, durationMin));
      if (plan) {
        times.add(time);
        operatorsBySlot[time] = [...new Set(plan.map((phase) => phase.operatorId))];
      }
    }
  }
  return { slots: [...times].sort(), operatorsBySlot, operators: qt.operators.map((op: any) => ({ id: op.id, name: op.name })), durationMin: qt.durationMin, estimatedPriceCents: qt.estimatedPriceCents, serviceIds: qt.serviceIds };
}

export async function createRequest(customerId: number, input: z.infer<typeof appointmentRequestSchema> & { request?: Request }) {
  const [dog] = await db.select().from(dogs).where(and(eq(dogs.id, input.dogId), eq(dogs.ownerId, customerId), eq(dogs.archived, false)));
  if (!dog) throw new HttpError(404, "Cane non trovato");
  if (!customerDogSchema.safeParse(dog).success) throw new HttpError(422, "Completa i dati obbligatori della scheda cane nella tua area personale.");
  const [photo] = await db.select().from(dogPhotos).where(eq(dogPhotos.dogId, dog.id)).limit(1);
  const [cust] = await db.select().from(users).where(eq(users.id, customerId));
  if (!cust?.consentPrivacy) throw new HttpError(422, "Completa la registrazione e la presa visione dell’informativa prima di prenotare.");
  const [receipt] = await db.select().from(customerConsents)
    .where(and(eq(customerConsents.userId, customerId), eq(customerConsents.kind, "privacy"), eq(customerConsents.granted, true)))
    .orderBy(desc(customerConsents.id)).limit(1);
  const qt = await quoteServices(input.serviceIds, { ...dog, coatKnots: false, coatShedding: false });
  const s = await getSettings();
  if (input.preferredOperatorId && !s.booking.allowCustomerOperatorChoice) throw new HttpError(400, "La scelta dell’operatore non è attiva.");
  if (input.preferredOperatorId && !qt.operators.some((op: any) => op.id === input.preferredOperatorId)) throw new HttpError(400, "L’operatore preferito non è abilitato a tutti i servizi richiesti.");
  const start = romeToDate(input.date, input.time);
  const [received] = await db.select().from(appointments).where(eq(appointments.requestKey, input.requestKey));
  if (received) {
    if (received.customerId !== customerId || received.dogId !== dog.id || received.startAt.getTime() !== start.getTime() ||
       JSON.stringify(received.requestedServiceIds) !== JSON.stringify(qt.serviceIds) ||
       (received.reservedOperatorId ?? null) !== (input.preferredOperatorId ?? null)) throw new HttpError(409, "Identificativo già usato per una richiesta diversa");
    return { ...received, duplicate: true };
  }
  if (start.getTime() < Date.now() + s.booking.minNoticeHours * 3600_000) throw new HttpError(409, "L’orario è troppo vicino: scegli un altro orario.");
  if (input.date > addDays(todayRome(), s.booking.maxDaysAhead)) throw new HttpError(400, "Data oltre il periodo prenotabile");
  if (input.boarding && !s.site.boardingEnabled) throw new HttpError(400, "Le richieste pensione non sono attive.");
  let specialRequests: SpecialRequestRecord[];
  try { specialRequests = normalizeSpecialRequests(s.booking.specialRequests || [], input.specialRequests); }
  catch (error: any) { throw new HttpError(400, error?.message || "Controlla le richieste particolari."); }
  const app = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`booking-dog:${dog.id}:${input.date}`}))`);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`booking:${customerId}:${input.requestKey}`}))`);
    const [replay] = await tx.select().from(appointments).where(eq(appointments.requestKey, input.requestKey));
    if (replay) {
      if (replay.customerId !== customerId || replay.dogId !== dog.id || replay.startAt.getTime() !== start.getTime() ||
         JSON.stringify(replay.requestedServiceIds) !== JSON.stringify(qt.serviceIds) ||
         (replay.reservedOperatorId ?? null) !== (input.preferredOperatorId ?? null)) throw new HttpError(409, "Identificativo già usato per una richiesta diversa");
      return { ...replay, duplicate: true };
    }
    const endAt = new Date(start.getTime() + qt.durationMin * 60_000);
    const [same] = await tx.select().from(appointments).where(and(eq(appointments.dogId, dog.id),
      sql`${appointments.startAt} < ${endAt}`, sql`${appointments.endAt} > ${start}`,
      sql`${appointments.status} in ('richiesta','in_valutazione','proposta','confermata','attesa_pagamento')`));
    if (same) throw new HttpError(409, "Esiste già una richiesta per questo animale in questo intervallo.");
    const plan = await findSequentialBookingPlan(tx, qt, start, input.preferredOperatorId, true);
    if (!plan) throw new HttpError(409, "L’orario non è più disponibile per tutte le fasi. Scegline un altro.");
    const [a] = await tx.insert(appointments).values({
      customerId, dogId: dog.id, serviceId: qt.serviceIds[0], requestedServiceIds: qt.serviceIds, operatorId: null,
      reservedOperatorId: input.preferredOperatorId ?? null, startAt: start, endAt, durationMin: qt.durationMin,
      coatKnotsToday: input.coatKnotsToday, coatSheddingToday: input.coatSheddingToday,
      durationNeedsReview: input.coatKnotsToday || input.coatSheddingToday || specialRequests.length > 0,
      specialRequests,
      status: "richiesta", customerNotes: input.notes || null, alternativeAvailability: input.alternativeAvailability || null,
      estimatedPriceCents: qt.estimatedPriceCents, privacyAcknowledgedAt: receipt?.createdAt ?? cust.consentDate, privacyVersion: receipt?.policyVersion ?? null,
      servicePriceSnapshot: qt.servicePriceSnapshot,
      privacyAcknowledgementProof: "presa_visione_gia_registrata_alla_registrazione", requestKey: input.requestKey,
      paymentMode: s.payments.defaultMode, source: "online",
    }).returning();
    await tx.insert(appointmentWorkSteps).values(plan.map((phase, sortOrder) => ({
      appointmentId: a.id, sortOrder, serviceId: phase.serviceId, operatorId: phase.operatorId, resourceId: null,
      startAt: phase.startAt, endAt: phase.endAt, durationMin: phase.durationMin,
      priceCents: phase.priceCents ?? null, serviceNameSnapshot: phase.serviceName,
    })));
    await logEvent(tx, a.id, customerId, "richiesta_creata", null, "richiesta", { serviceIds: qt.serviceIds,
      coatKnotsToday: input.coatKnotsToday, coatSheddingToday: input.coatSheddingToday, specialRequests,
      durationNeedsReview: a.durationNeedsReview, privacySource: "registrazione", preferredOperatorId: input.preferredOperatorId ?? null,
      autoAssignedOperatorIds: [...new Set(plan.map((phase) => phase.operatorId))] });
    if (photo) await tx.insert(appointmentPhotos).values({ appointmentId: a.id, storageKey: photo.storageKey });
    if (input.boarding) {
      const [boarding] = await tx.insert(boardingRequests).values({ ...input.boarding, customerId, dogId: dog.id,
        customerNotes: `Collegata alla richiesta toelettatura ${a.id}. ${input.notes || ""}`.slice(0, 2000) }).returning();
      await tx.insert(boardingEvents).values({ boardingId: boarding.id, actorId: customerId, action: "richiesta",
        message: `Richiesta congiunta alla toelettatura ${a.id}` });
      await logEvent(tx, a.id, customerId, "pensione_richiesta", null, null, { boardingRequestId: boarding.id });
    }
    return { ...a, duplicate: false };
  });
  if (app.duplicate) return app;
  try {
    await notifyUser(cust, {
        title: "Richiesta inviata", body: `${qt.services.map((x) => x.name).join(", ")} per ${dog.name} il ${fmtRome(app.startAt)}: attendi la conferma di Dog's Planet.`,
        url: "/account/appuntamenti", template: "richiesta_ricevuta", dedupeKey: `booking-received:${app.id}`, vars: { cane: dog.name,
          servizio: qt.services.map((x) => x.name).join(", ") + (input.boarding ? `; richiesta pensione dal ${input.boarding.startDate} al ${input.boarding.endDate}` : ""), data: fmtRome(app.startAt) },
      });
    await notifyStaff("richieste", {
      title: "Nuova richiesta di prenotazione",
      body: `${dog.name} – ${qt.services.map((x) => x.name).join(", ")} il ${fmtRome(app.startAt)}.${specialRequests.length ? ` Richieste particolari: ${specialRequests.map(formatSpecialRequest).join("; ")}.` : ""}${input.preferredOperatorId ? " Preferenza operatore indicata, da confermare." : " Operatori assegnati automaticamente in base a competenze e disponibilità, in attesa della tua conferma."}${app.durationNeedsReview ? " Durata da verificare: muta e/o nodi." : ""}${input.boarding ? ` Anche pensione dal ${input.boarding.startDate} al ${input.boarding.endDate}.` : ""}`,
      url: `/admin/richieste?id=${app.id}`, emailTo: s.business.email, dedupeKey: `booking-staff:${app.id}`,
    });
  } catch {
    await logEvent(db, app.id, null, "notifiche_da_verificare", null, null, { message: "Richiesta salvata; controllare i registri di invio." });
  }
  return app;
}

async function loadFull(id: number) {
  const [row] = await db.select({ a: appointments, customer: users, dog: dogs, service: services })
    .from(appointments)
    .innerJoin(users, eq(users.id, appointments.customerId))
    .innerJoin(dogs, eq(dogs.id, appointments.dogId))
    .innerJoin(services, eq(services.id, appointments.serviceId))
    .where(eq(appointments.id, id));
  if (!row) throw new HttpError(404, "Appuntamento non trovato");
  return row;
}

export async function paidTotal(appointmentId: number, tx: any = db) {
  return paidAmountFor("appointmentId", appointmentId, tx);
}

async function replanWorkSteps(tx: any, appointmentId: number, steps: any[], startAt: Date) {
  const scheduled = sequenceWorkSteps(startAt, steps);
  const operatorLocks = [...new Map(scheduled.filter((step) => step.operatorId).map((step) => {
    const day = dateToRome(step.startAt).day;
    return [`${day}:${step.operatorId}`, { id: step.operatorId, day }];
  })).values()].sort((a, b) => a.day.localeCompare(b.day) || a.id - b.id);
  const resourceLocks = [...new Map(scheduled.filter((step) => step.resourceId).map((step) => {
    const day = dateToRome(step.startAt).day;
    return [`${day}:${step.resourceId}`, { id: step.resourceId, day }];
  })).values()].sort((a, b) => a.day.localeCompare(b.day) || a.id - b.id);
  for (const lock of operatorLocks) await lockOperatorDay(tx, lock.id, lock.day);
  for (const lock of resourceLocks) await lockResourceDay(tx, lock.id, lock.day);
  for (const step of scheduled) {
    if (dateToRome(step.startAt).day !== dateToRome(new Date(step.endAt.getTime() - 1)).day) throw new HttpError(400, "Le fasi devono restare nella stessa giornata.");
    const [service] = await tx.select().from(services).where(eq(services.id, step.serviceId));
    if (!service?.active) throw new HttpError(409, "Una prestazione di una fase non è più attiva.");
    if (step.operatorId) {
      const allowed = await compatibleOperatorsForServices([step.serviceId], false, tx);
      if (!allowed.some((operator: any) => operator.id === step.operatorId)) throw new HttpError(409, `L’operatore non è più abilitato a ${service.name}.`);
      try { await assertSlotFree(tx, step.operatorId, step.startAt, step.durationMin, appointmentId); }
      catch (error: any) { throw new HttpError(409, error?.message || "Un operatore non è più disponibile."); }
    }
    if (step.resourceId) {
      const [resource] = await tx.select().from(resources).where(and(eq(resources.id, step.resourceId), eq(resources.active, true)));
      if (!resource) throw new HttpError(409, "Una postazione pianificata non è più attiva.");
      try { await assertResourceSlotFree(tx, step.resourceId, step.startAt, step.endAt, appointmentId); }
      catch (error: any) { throw new HttpError(409, error?.message || "Una postazione non è più disponibile."); }
    }
    await tx.update(appointmentWorkSteps).set({ startAt: step.startAt, endAt: step.endAt }).where(eq(appointmentWorkSteps.id, step.id));
  }
  return { startAt, endAt: scheduled[scheduled.length - 1].endAt, durationMin: scheduled.reduce((sum, step) => sum + step.durationMin, 0) };
}

type ActionInput = {
  action: "valuta" | "conferma" | "rifiuta" | "proponi" | "richiedi_pagamento" | "completa" | "assente" | "annulla" | "accetta_proposta" | "rifiuta_proposta";
  reason?: string | null;
  startAt?: Date; operatorId?: number | null; durationMin?: number; finalPriceCents?: number | null;
  paymentMode?: "nessuno" | "acconto" | "saldo" | "negozio"; depositCents?: number | null; force?: boolean;
  treatmentNotes?: string | null;
  expectedUpdatedAt?: string;
};

const ALLOWED: Record<ActionInput["action"], AppointmentStatus[]> = {
  valuta: ["richiesta"],
  conferma: ["richiesta", "in_valutazione", "proposta", "attesa_pagamento"],
  rifiuta: ["richiesta", "in_valutazione", "proposta"],
  proponi: ["richiesta", "in_valutazione", "proposta", "confermata"],
  richiedi_pagamento: ["richiesta", "in_valutazione", "confermata"],
  completa: ["confermata", "attesa_pagamento"],
  assente: ["confermata", "attesa_pagamento"],
  annulla: ["richiesta", "in_valutazione", "proposta", "confermata", "attesa_pagamento"],
  accetta_proposta: ["proposta"],
  rifiuta_proposta: ["proposta"],
};

/** Applica un'azione di flusso all'appuntamento con validazioni, tracciamento e notifiche. */
export async function applyAction(appointmentId: number, actor: { id: number; role: string }, input: ActionInput) {
  const before = await loadFull(appointmentId);
  const a = before.a;
  if (input.expectedUpdatedAt && new Date(input.expectedUpdatedAt).getTime() !== a.updatedAt.getTime()) throw new HttpError(409, "L’appuntamento è stato aggiornato: riaprilo prima di riprovare.");
  if (!ALLOWED[input.action].includes(a.status)) throw new HttpError(400, `Azione non consentita nello stato "${STATUS_LABELS[a.status]}"`);
  const isCustomer = actor.role === "customer";
  if (isCustomer && !["accetta_proposta", "rifiuta_proposta", "annulla"].includes(input.action)) throw new HttpError(403, "Permesso negato");
  if (isCustomer && a.customerId !== actor.id) throw new HttpError(404, "Appuntamento non trovato");
  const settings = await getSettings();
  let lateCancel = false;
  if (input.action === "annulla" && !["richiesta", "in_valutazione"].includes(a.status)) {
    lateCancel = !withinDeadline(a.startAt, settings.cancellation.cancelHours);
    if (isCustomer && lateCancel) throw new HttpError(400, `Il termine per annullare online è di ${settings.cancellation.cancelHours} ore prima: invia una richiesta al salone`);
  }
  if (input.action === "annulla" && !isCustomer && !input.reason) throw new HttpError(400, "Indica il motivo dell'annullamento");
  if (input.force && actor.role !== "admin") throw new HttpError(403, "Solo l'amministratore può forzare sovrapposizioni o orari fuori turno");

  let earnedPoints = 0;
  const updated = await db.transaction(async (tx) => {
    const [locked] = await tx.select({ updatedAt: appointments.updatedAt, status: appointments.status }).from(appointments).where(eq(appointments.id, a.id)).for("update");
    if (!locked || locked.status !== a.status || locked.updatedAt.getTime() !== a.updatedAt.getTime())
      throw new HttpError(409, "L’appuntamento è stato aggiornato: riaprilo prima di riprovare.");
    const patch: Partial<Appointment> = { updatedAt: new Date() };
    let to: AppointmentStatus = a.status;
    const s = await getSettings();
    const workSteps = await tx.select().from(appointmentWorkSteps).where(eq(appointmentWorkSteps.appointmentId, a.id)).orderBy(appointmentWorkSteps.sortOrder);
    const payModeOnline = (m?: string) => m === "acconto" || m === "saldo";

    switch (input.action) {
      case "valuta": to = "in_valutazione"; break;
      case "conferma": {
        const start = input.startAt ?? a.startAt;
        const dur = input.durationMin ?? a.durationMin;
        if (workSteps.length) {
          const plannedDuration = workSteps.reduce((sum: number, step: any) => sum + step.durationMin, 0);
          if (dur !== plannedDuration) throw new HttpError(400, "La durata deve coincidere con la somma delle fasi di lavorazione.");
          const plan = await replanWorkSteps(tx, a.id, workSteps, start);
          Object.assign(patch, { operatorId: null, reservedOperatorId: null, resourceId: null, durationNeedsReview: false, startAt: start, durationMin: dur, endAt: plan.endAt, allowOverlap: false, proposedStartAt: null, proposedOperatorId: null });
        } else {
          const opId = input.operatorId ?? a.operatorId;
          if (!opId) throw new HttpError(400, "Assegna un operatore");
          if (!(await compatibleOperatorsForServices(a.requestedServiceIds?.length ? a.requestedServiceIds : [a.serviceId], false, tx)).some((op: any) => op.id === opId))
            throw new HttpError(400, "L’operatore deve essere abilitato a tutti i servizi richiesti");
          if (!input.force) await assertSlotFree(tx, opId, start, dur, a.id);
          Object.assign(patch, { operatorId: opId, reservedOperatorId: null, durationNeedsReview: false, startAt: start, durationMin: dur, endAt: new Date(start.getTime() + dur * 60_000), allowOverlap: !!input.force, proposedStartAt: null, proposedOperatorId: null });
        }
        if (input.finalPriceCents !== undefined) patch.finalPriceCents = input.finalPriceCents;
        const mode = input.paymentMode ?? a.paymentMode;
        patch.paymentMode = mode;
        if (input.depositCents !== undefined) patch.depositCents = input.depositCents;
        const due = mode === "saldo" ? (patch.finalPriceCents ?? a.finalPriceCents ?? a.estimatedPriceCents ?? 0)
          : mode === "acconto" ? (patch.depositCents ?? a.depositCents ?? 0) : 0;
        const paid = await paidTotal(a.id, tx);
        to = payModeOnline(mode) && due > paid ? "attesa_pagamento" : "confermata";
        break;
      }
      case "rifiuta": to = "rifiutata"; break;
      case "proponi": {
        if (!input.startAt) throw new HttpError(400, "Indica il nuovo orario proposto");
        const dur = input.durationMin ?? a.durationMin;
        if (workSteps.length) {
          const plannedDuration = workSteps.reduce((sum: number, step: any) => sum + step.durationMin, 0);
          if (dur !== plannedDuration) throw new HttpError(400, "La durata deve coincidere con la somma delle fasi di lavorazione.");
          await replanWorkSteps(tx, a.id, workSteps, input.startAt);
          Object.assign(patch, { proposedStartAt: input.startAt, proposedOperatorId: null, durationMin: dur });
        } else {
          const opId = input.operatorId ?? a.operatorId ?? a.reservedOperatorId;
          if (!opId || !(await compatibleOperatorsForServices(a.requestedServiceIds?.length ? a.requestedServiceIds : [a.serviceId], false, tx)).some((op: any) => op.id === opId))
            throw new HttpError(400, "Scegli un operatore abilitato a tutti i servizi");
          if (!input.force) await assertSlotFree(tx, opId, input.startAt, dur, a.id);
          Object.assign(patch, { proposedStartAt: input.startAt, proposedOperatorId: opId, durationMin: dur });
        }
        to = "proposta"; break;
      }
      case "accetta_proposta": {
        if (!a.proposedStartAt) throw new HttpError(400, "Nessuna proposta da accettare");
        if (workSteps.length) {
          const plan = await replanWorkSteps(tx, a.id, workSteps, a.proposedStartAt);
          Object.assign(patch, { startAt: a.proposedStartAt, endAt: plan.endAt, operatorId: null, reservedOperatorId: null, resourceId: null, durationNeedsReview: false, proposedStartAt: null, proposedOperatorId: null });
        } else {
          const opId = a.proposedOperatorId ?? a.operatorId!;
          if (!(await compatibleOperatorsForServices(a.requestedServiceIds?.length ? a.requestedServiceIds : [a.serviceId], false, tx)).some((op: any) => op.id === opId))
            throw new HttpError(409, "Il salone deve verificare nuovamente l’operatore proposto");
          await assertSlotFree(tx, opId, a.proposedStartAt, a.durationMin, a.id);
          Object.assign(patch, { startAt: a.proposedStartAt, endAt: new Date(a.proposedStartAt.getTime() + a.durationMin * 60_000), operatorId: opId, reservedOperatorId: null, durationNeedsReview: false, proposedStartAt: null, proposedOperatorId: null });
        }
        const due = a.paymentMode === "saldo" ? (a.finalPriceCents ?? a.estimatedPriceCents ?? 0) : a.paymentMode === "acconto" ? (a.depositCents ?? 0) : 0;
        to = payModeOnline(a.paymentMode) && due > (await paidTotal(a.id, tx)) ? "attesa_pagamento" : "confermata";
        break;
      }
      case "rifiuta_proposta": {
        if (workSteps.length) await replanWorkSteps(tx, a.id, workSteps, a.startAt);
        to = "annullata"; break;
      }
      case "richiedi_pagamento": {
        const mode = input.paymentMode ?? (a.paymentMode === "nessuno" || a.paymentMode === "negozio" ? "acconto" : a.paymentMode);
        if (!payModeOnline(mode)) throw new HttpError(400, "Scegli acconto o saldo online");
        if (input.finalPriceCents !== undefined) patch.finalPriceCents = input.finalPriceCents;
        let dep = input.depositCents ?? a.depositCents;
        const price = patch.finalPriceCents ?? a.finalPriceCents ?? a.estimatedPriceCents;
        if (mode === "acconto" && !dep && price) dep = Math.round((price * s.payments.depositPercent) / 100);
        if (mode === "acconto" && !dep) throw new HttpError(400, "Indica l'importo dell'acconto");
        if (mode === "saldo" && !price) throw new HttpError(400, "Indica il prezzo definitivo");
        if (a.status !== "confermata" && a.operatorId) await assertSlotFree(tx, a.operatorId, a.startAt, a.durationMin, a.id);
        Object.assign(patch, { paymentMode: mode, depositCents: dep ?? null });
        to = "attesa_pagamento"; break;
      }
      case "completa": {
        to = "completata";
        if (input.finalPriceCents !== undefined) patch.finalPriceCents = input.finalPriceCents;
        if (input.treatmentNotes !== undefined) patch.treatmentNotes = input.treatmentNotes;
        break;
      }
      case "assente": to = "assente"; break;
      case "annulla": {
        to = "annullata";
        Object.assign(patch, { cancelReason: input.reason || (isCustomer ? "Annullato dal cliente" : null), cancelledAt: new Date(), cancelledBy: isCustomer ? "cliente" : "salone", lateCancel });
        break;
      }
    }
    patch.status = to;
    if (input.action === "conferma" || input.action === "accetta_proposta") patch.reminderSentAt = null;
    if (input.reason && !isCustomer && input.action !== "annulla") patch.adminNotes = [a.adminNotes, input.reason].filter(Boolean).join("\n");
    const [u] = await tx.update(appointments).set(patch)
      .where(and(eq(appointments.id, a.id), eq(appointments.status, a.status))).returning();
    if (!u) throw new HttpError(409, "L’appuntamento è stato aggiornato: ricarica prima di riprovare.");
    await logEvent(tx, a.id, actor.id, input.action, a.status, to, { reason: input.reason, force: !!input.force, ...(input.startAt ? { startAt: input.startAt } : {}) });
    if (to === "confermata" && a.status !== to) await notifyAppointmentConfirmed(a.id, tx);

    if (to === "completata" && before.service.earnsPoints) {
      const paid = await paidTotal(a.id, tx);
      const base = paid > 0 ? paid : (u.finalPriceCents ?? 0);
      earnedPoints = await awardForAmount(a.customerId, base, `Servizio: ${before.service.name}`, { appointmentId: a.id, createdBy: actor.id, target: "servizi" }, tx);
    }
    return u;
  });

  // notifiche al cliente (email da template + push + in-app)
  const c = before.customer;
  const [op] = updated.operatorId ? await db.select().from(operators).where(eq(operators.id, updated.operatorId)) : [];
  const when = fmtRome(updated.proposedStartAt ?? updated.startAt);
  const due = updated.paymentMode === "saldo" ? (updated.finalPriceCents ?? updated.estimatedPriceCents) : updated.depositCents;
  const vars = { cane: before.dog.name, servizio: before.service.name, data: when, operatore: op?.name ?? "", messaggio: input.reason ?? "", importo: euro(due), punti: earnedPoints };
  const msgs: Partial<Record<AppointmentStatus, { title: string; body: string; template: string }>> = {
    confermata: { title: "Prenotazione confermata ✔", body: `Ti aspettiamo ${when} per ${before.service.name} di ${before.dog.name}.`, template: "appuntamento_confermato" },
    attesa_pagamento: { title: "Prenotazione: pagamento richiesto", body: `Per confermare ${before.service.name} del ${when} completa il pagamento dalla tua area personale.`, template: "appuntamento_pagamento" },
    rifiutata: { title: "Richiesta non accettata", body: `Non possiamo accogliere la richiesta del ${fmtRome(a.startAt)}.${input.reason ? " " + input.reason : ""}`, template: "appuntamento_rifiutato" },
    proposta: { title: "Ti proponiamo un nuovo orario", body: `Per ${before.dog.name} ti proponiamo ${when}. Accetta o rifiuta dalla tua area personale.`, template: "appuntamento_proposta" },
    annullata: { title: "Appuntamento annullato", body: `L'appuntamento del ${fmtRome(a.startAt)} è stato annullato.`, template: "appuntamento_annullato" },
    completata: { title: "Grazie per aver scelto Dog's Planet!", body: `${before.dog.name} è pronto e bellissimo.${earnedPoints ? ` +${earnedPoints} punti Fidelity.` : ""}`, template: "appuntamento_completato" },
  };
  const m = msgs[updated.status];
  if (m && updated.status !== a.status) {
    if (isCustomer) await notifyStaff("richieste", { title: `Cliente: ${m.title}`, body: `${c.firstName} ${c.lastName} – ${before.dog.name}`, url: `/admin/richieste?id=${a.id}` });
    if (updated.status === "confermata") {
      kickQueue();
      await pushUserNotification(c, m);
    }
    else if (!isCustomer) await notifyUser(c, { title: m.title, body: m.body, url: "/account/appuntamenti", template: m.template, vars });
  }
  if (updated.status === "confermata") await scheduleOneSignalReminder(a.id);
  else if (a.status === "confermata") await cancelOneSignalAppointmentReminder(a.id);
  return updated;
}
