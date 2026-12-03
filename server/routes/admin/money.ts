import { Router } from "express";
import { z } from "zod";
import { and, asc, desc, eq, gte, inArray, lt, lte, sql, ilike, or } from "drizzle-orm";
import { db } from "../../db";
import { payments, appointments, selfserviceIncomes, loyaltyCards, loyaltyTransactions, loyaltyRewards, users, orders, privacyContacts } from "../../../shared/schema";
import { requirePerm, requireAdmin, requireNonOperator } from "../../auth";
import { crud } from "../../crud";
import { audit } from "../../services/audit";
import { ensureCard, adjust, redeem, reverseFor, extendExpiry, upcomingExpiries } from "../../services/loyalty";
import { sendXlsx, sendPdf } from "../../services/exporter";
import { services as servicesT, dogs as dogsT } from "../../../shared/schema";
import { paidTotal, logEvent } from "../../services/appointments";
import { notifyAppointmentConfirmed, pushAppointmentConfirmed } from "../../services/appointment-mail";
import { scheduleOneSignalReminder } from "../../services/onesignal";
import { kickQueue } from "../../services/email";
import { getSettings } from "../../services/settings";
import { h, HttpError, id, paging, zDay, zOptStr, toCsv } from "../../util";
import { romeToDate, addDays } from "../../time";
import membershipRoutes from "./membership";
import { cardTarget, memberPhone, memberPhoneSql, resolveCard } from "../../services/loyalty-membership";
import { getFinancialSummary, paidAmountFor, getOutstanding } from "../../services/accounting";
import { reviewTransfer, safePayment, sendTransferReceipt } from "../../services/bank-transfers";
import { commitStock } from "../../services/shop";

const r = Router();
r.use(membershipRoutes);

// ---------- pagamenti ----------
r.get("/payments/:id/receipt", requirePerm("incassi"), requireNonOperator, h(async (req, res) => {
  const [payment] = await db.select().from(payments).where(eq(payments.id, id(req.params.id)));
  if (!payment) throw new HttpError(404, "Pagamento non trovato.");
  await sendTransferReceipt(payment, res);
}));
r.post("/payments/:id/review-transfer", requireAdmin, h(async (req, res) => {
  const input = z.object({ action: z.enum(["confirm", "reject"]), note: z.string().trim().min(3).max(1000) }).parse(req.body);
  const outcome = await reviewTransfer(id(req.params.id), req.user!.id, input.action, input.note);
  await audit(req, `bank_transfer_${input.action}`, "payment", outcome.payment.id, { note: input.note });
  kickQueue();
  if (outcome.confirmedAppointmentId) {
    await pushAppointmentConfirmed(outcome.confirmedAppointmentId);
    await scheduleOneSignalReminder(outcome.confirmedAppointmentId);
  }
  res.json(safePayment(outcome.payment));
}));
r.get("/payments", requirePerm("incassi"), requireNonOperator, h(async (req, res) => {
  const q = z.object({ from: zDay, to: zDay, method: z.string().optional(), status: z.string().optional(), category: z.string().max(80).optional(), q: z.string().max(120).optional(), channel: z.enum(["toelettatura", "shop", "pensione", "altro", "selfservice"]).optional() }).parse(req.query);
  const from = romeToDate(q.from, "00:00"), to = romeToDate(addDays(q.to, 1), "00:00");
  const { page, pageSize, offset } = paging(req);
  const format = req.query.format;
  const exporting = format === "csv" || format === "xlsx" || format === "pdf";
  const search = q.q?.trim();
  const pattern = search ? `%${search.replace(/[\\%_]/g, "\\$&")}%` : undefined;
  const paymentWhere = sql`
    coalesce(p.paid_at, p.created_at) >= ${from} and coalesce(p.paid_at, p.created_at) < ${to}
    ${q.method ? sql`and p.method = ${q.method}` : sql``}
    ${q.status ? sql`and p.status = ${q.status}` : sql``}
    ${q.channel === "selfservice" ? sql`and false` : q.channel === "toelettatura" ? sql`and p.appointment_id is not null` : q.channel === "shop" ? sql`and p.order_id is not null` : q.channel === "pensione" ? sql`and p.boarding_id is not null`
      : q.channel === "altro" ? sql`and p.appointment_id is null and p.order_id is null and p.boarding_id is null` : sql``}
    ${q.category ? q.category === "Self-service" ? sql`and false` : sql`and (
      (p.order_id is not null and exists (
        select 1 from order_items oi
        where oi.order_id = p.order_id
          and coalesce(nullif(trim(oi.category), ''), case when oi.item_type = 'service' then 'Toelettatura servita' else 'Shop' end) = ${q.category}
      )) or (p.order_id is not null and not exists (select 1 from order_items empty_item where empty_item.order_id = p.order_id) and ${q.category} = 'Shop')
        or (p.order_id is null and case when p.appointment_id is not null then 'Toelettatura servita'
        when p.boarding_id is not null then 'Pensione' else 'Altro' end = ${q.category})
    )` : sql``}
    ${pattern ? sql`and (
      p.reason ilike ${pattern} escape '\\' or p.note ilike ${pattern} escape '\\'
      or p.id::text ilike ${pattern} escape '\\'
      or concat_ws(' ', u.first_name, u.last_name) ilike ${pattern} escape '\\'
      or exists (select 1 from appointments ax join dogs dx on dx.id = ax.dog_id where ax.id = p.appointment_id and dx.name ilike ${pattern} escape '\\')
      or exists (select 1 from boarding_requests bx join dogs dbx on dbx.id = bx.dog_id where bx.id = p.boarding_id and dbx.name ilike ${pattern} escape '\\')
      or exists (select 1 from appointments ax join operators ox on ox.id = ax.operator_id where ax.id = p.appointment_id and ox.name ilike ${pattern} escape '\\')
      or exists (select 1 from appointments ax join services sx on sx.id = ax.service_id where ax.id = p.appointment_id and sx.name ilike ${pattern} escape '\\')
      or exists (select 1 from order_items ix where ix.order_id = p.order_id and (ix.name ilike ${pattern} escape '\\' or ix.category ilike ${pattern} escape '\\'))
    )` : sql``}
  `;
  const includeSelfservice = (!q.channel || q.channel === "selfservice") && (!q.status || q.status === "pagato")
    && (!q.category || q.category === "Self-service");
  const selfserviceWhere = sql`
    income_date between ${q.from} and ${q.to}
    ${q.method ? sql`and method = ${q.method}` : sql``}
    ${includeSelfservice ? sql`` : sql`and false`}
    ${pattern ? sql`and (station ilike ${pattern} escape '\\' or coalesce(category, '') ilike ${pattern} escape '\\' or coalesce(note, '') ilike ${pattern} escape '\\' or id::text ilike ${pattern} escape '\\' or ('selfservice-' || id::text) ilike ${pattern} escape '\\')` : sql``}
  `;
  const matching = sql`
    select p.id, 'payment'::text as source, coalesce(p.paid_at, p.created_at) as sort_at, p.created_at as sort_created_at, p.order_id,
      case when p.method = 'bonifico' and p.status = 'in_attesa' then p.amount_cents else 0 end as pending_cents
    from payments p left join users u on u.id = p.customer_id
    where ${paymentWhere}
    union all
    select si.id, 'selfservice'::text as source, (si.income_date + time '12:00') at time zone 'Europe/Rome' as sort_at,
      si.created_at as sort_created_at, null::integer as order_id, 0 as pending_cents
    from selfservice_incomes si where ${selfserviceWhere}
  `;
  const selection = await db.execute(sql`
    with matching as (${matching})
    select count(*) over()::int as total_rows, coalesce(sum(pending_cents) over(), 0)::int as pending_transfer_cents,
      source, id, sort_at, sort_created_at, order_id
    from matching
    order by sort_at desc, sort_created_at desc, id desc, source asc
    ${exporting ? sql`` : sql`limit ${pageSize} offset ${offset}`}
  `);
  const selectedRows = selection.rows as any[];
  let totalRows = Number(selectedRows[0]?.total_rows || 0);
  const pendingTransferCents = Number(selectedRows[0]?.pending_transfer_cents || 0);
  if (!selectedRows.length && offset > 0 && !exporting) {
    const [totals] = (await db.execute(sql`
      with matching as (${matching})
      select count(*)::int as total_rows, coalesce(sum(pending_cents), 0)::int as pending_transfer_cents from matching
    `)).rows as any[];
    totalRows = Number(totals?.total_rows || 0);
  }
  const selected = selectedRows.filter((row) => row.source).map((row) => ({ source: row.source as string, id: Number(row.id), orderId: row.order_id == null ? null : Number(row.order_id) }));
  const paymentIds = selected.filter((row) => row.source === "payment").map((row) => row.id);
  const selfserviceIds = selected.filter((row) => row.source === "selfservice").map((row) => row.id);
  const orderIds = [...new Set(selected.filter((row) => row.source === "payment").map((row) => row.orderId).filter((id): id is number => id != null))];
  const rowsPromise = paymentIds.length ? db.select({ p: payments, customer: sql<string>`${users.firstName} || ' ' || ${users.lastName}` })
    .from(payments).leftJoin(users, eq(users.id, payments.customerId)).where(inArray(payments.id, paymentIds)) : [];
  const detailsPromise = paymentIds.length ? db.execute(sql`
    select p.id, coalesce(d.name, bd.name) as dog, op.name as operator,
      coalesce(s.name, 'Pagamento') as service,
      case when p.appointment_id is not null then 'Toelettatura servita'
        when p.boarding_id is not null then 'Pensione' when p.order_id is not null then 'Shop' else 'Altro' end as base_category
    from payments p left join appointments a on a.id=p.appointment_id
      left join dogs d on d.id=a.dog_id left join services s on s.id=a.service_id
      left join operators op on op.id=a.operator_id
      left join boarding_requests b on b.id=p.boarding_id left join dogs bd on bd.id=b.dog_id
    where p.id in (${sql.join(paymentIds.map((id) => sql`${id}`), sql`, `)})
  `).then((result) => result.rows as any[]) : Promise.resolve([] as any[]);
  const saleItemsPromise = orderIds.length ? db.execute(sql`select order_id, name, qty, item_type, category
    from order_items where order_id in (${sql.join(orderIds.map((id) => sql`${id}`), sql`, `)}) order by id`).then((result) => result.rows as any[]) : Promise.resolve([] as any[]);
  const selfservicePromise = selfserviceIds.length ? db.select().from(selfserviceIncomes).where(inArray(selfserviceIncomes.id, selfserviceIds)) : [];
  const financePromise = getFinancialSummary({
    from: q.from, to: q.to, method: q.method,
    channel: q.channel === "shop" ? "shop" : q.channel,
    category: q.category,
    search,
    paymentIds: q.status && q.status !== "pagato" ? [] : undefined,
    selfserviceIds: q.status && q.status !== "pagato" ? [] : undefined,
  });
  const [rows, details, saleItems, selfservice, finance] = await Promise.all([
    rowsPromise, detailsPromise, saleItemsPromise, selfservicePromise, financePromise,
  ]);
  const detailsById = new Map(details.map((row) => [Number(row.id), row]));
  const itemsByOrderId = new Map<number, any[]>();
  for (const item of saleItems) {
    const orderId = Number(item.order_id);
    const group = itemsByOrderId.get(orderId) || [];
    group.push(item);
    itemsByOrderId.set(orderId, group);
  }
  const paymentList = new Map<number, any>();
  for (const x of rows) {
    const { receiptStorageKey, receiptMime, receiptFileName, ...safePayment } = x.p;
    const detail = detailsById.get(x.p.id);
    const items = itemsByOrderId.get(x.p.orderId ?? -1) || [];
    const categories = items.length ? [...new Set(items.map((item) => String(item.category || "").trim() || (item.item_type === "service" ? "Toelettatura servita" : "Shop")))] : [detail?.base_category || "Altro"];
    paymentList.set(x.p.id, {
      ...safePayment, hasReceipt: !!receiptStorageKey, sourceType: "payment", customer: x.customer,
      dog: detail?.dog, operator: detail?.operator, categories,
      description: items.length ? items.map((item) => `${item.qty} × ${item.name}`).join("; ") : x.p.boardingId ? "Pensione casalinga" : detail?.service,
    });
  }
  const selfserviceList = new Map<number, any>(selfservice.map((entry): [number, any] => [entry.id, {
      id: `selfservice-${entry.id}`, createdAt: entry.createdAt, paidAt: romeToDate(entry.incomeDate, "12:00"),
      customer: null, reason: `${entry.station}${entry.category ? ` · ${entry.category}` : ""}`,
      kind: "totale", method: entry.method, methodLabel: null, amountCents: entry.amountCents,
      status: "pagato", appointmentId: null, orderId: null, boardingId: null, note: entry.note,
      sourceType: "selfservice", sourceId: entry.id, hasReceipt: false, categories: ["Self-service"], description: entry.category || "Self-service",
    }]));
  const list: any[] = selected.map((row) => row.source === "payment" ? paymentList.get(row.id) : selfserviceList.get(row.id)).filter(Boolean);
  if (format === "csv") {
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="incassi-${q.from}-${q.to}.csv"`);
    return res.send(toCsv(list.map((p) => ({ data: p.paidAt ?? p.createdAt, cliente: p.customer, animale: p.dog, categoria: p.categories.join("; "), voci: p.description, operatore: p.operator, causale: p.reason, tipo: p.kind, metodo: p.methodLabel || p.method, importo: ((p.kind === "rimborso" ? -1 : 1) * p.amountCents / 100).toFixed(2), stato: p.status, appuntamento: p.appointmentId, ordine: p.orderId, note: p.note }))));
  }
  if (format === "xlsx" || format === "pdf") {
    const sheet = { name: "Movimenti", columns: [
      { key: "data", label: "Data", width: 14 }, { key: "customer", label: "Cliente", width: 16 }, { key: "dog", label: "Animale", width: 12 }, { key: "categorie", label: "Categorie", width: 18 }, { key: "description", label: "Voci", width: 24 }, { key: "operator", label: "Operatore", width: 12 }, { key: "reason", label: "Causale", width: 18 }, { key: "rif", label: "Collegato a", width: 12 },
      { key: "kind", label: "Tipo", width: 9 }, { key: "metodo", label: "Metodo", width: 12 }, { key: "importo", label: "Importo", money: true, width: 10 }, { key: "status", label: "Stato", width: 9 }, { key: "note", label: "Note", width: 18 }],
      rows: list.map((p) => ({ ...p, categorie: p.categories.join("; "), data: (p.paidAt ?? p.createdAt).toLocaleString("it-IT", { timeZone: "Europe/Rome" }), rif: p.appointmentId ? `App. #${p.appointmentId}` : p.orderId ? `Ordine #${p.orderId}` : p.boardingId ? `Pensione #${p.boardingId}` : "", metodo: p.methodLabel || p.method, importo: (p.kind === "rimborso" ? -1 : 1) * p.amountCents })) } as any;
    return req.query.format === "xlsx" ? sendXlsx(res, `incassi-${q.from}-${q.to}`, [sheet]) : sendPdf(res, `incassi-${q.from}-${q.to}`, "Pagamenti e incassi", `Dal ${q.from} al ${q.to}`, [sheet], "Contabilità gestionale: non sostituisce gli obblighi fiscali né la fatturazione elettronica.");
  }
  const byMethod: Record<string, number> = {};
  for (const row of finance.methods) byMethod[row.method] = row.cents;
  res.json({
    rows: list, totalCents: finance.totalReceivedCents, byMethod, selfserviceCents: finance.selfserviceCents,
    pendingTransferCents,
    pagination: { page, pageSize, totalRows, totalPages: Math.ceil(totalRows / pageSize) },
  });
}));

const linkTargetSchema = z.object({
  appointmentId: z.coerce.number().int().positive().optional(),
  boardingId: z.coerce.number().int().positive().optional(),
}).refine(value => Number(!!value.appointmentId) + Number(!!value.boardingId) === 1, "Scegli un solo appuntamento o soggiorno.");
type PaymentTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function lockLinkTarget(tx: PaymentTx, target: z.infer<typeof linkTargetSchema>) {
  if (target.appointmentId) {
    await tx.execute(sql`select pg_advisory_xact_lock(777, ${target.appointmentId}::int)`);
    const [a] = await tx.select().from(appointments).where(eq(appointments.id, target.appointmentId)).for("update");
    if (!a) throw new HttpError(404, "Appuntamento non trovato.");
    if (!["confermata", "completata", "attesa_pagamento"].includes(a.status)) throw new HttpError(409, "L’appuntamento non è incassabile in questo stato.");
    return { customerId: a.customerId, remaining: (a.finalPriceCents ?? a.estimatedPriceCents ?? 0) - await paidTotal(a.id, tx) };
  }
  const [b] = (await tx.execute(sql`select customer_id, price_cents, status from boarding_requests where id=${target.boardingId} for update`)).rows as any[];
  if (!b) throw new HttpError(404, "Soggiorno non trovato.");
  if (!["confermata", "in_corso", "completata"].includes(b.status)) throw new HttpError(409, "Il soggiorno non è incassabile in questo stato.");
  return { customerId: Number(b.customer_id), remaining: Number(b.price_cents ?? 0) - await paidAmountFor("boardingId", target.boardingId!, tx) };
}

/** Solo proposta di candidati: nessuna associazione automatica per nome o importo. */
r.get("/unlinked-payments", requirePerm("pagamenti"), h(async (req, res) => {
  const target = linkTargetSchema.parse(req.query);
  const paymentId = z.coerce.number().int().positive().optional().parse(req.query.paymentId);
  const rows = await db.transaction(async tx => {
    const linked = await lockLinkTarget(tx, target);
    return tx.select({ id: payments.id, amountCents: payments.amountCents, paidAt: payments.paidAt,
      method: payments.method, reason: payments.reason, note: payments.note, customerId: payments.customerId })
      .from(payments).where(and(
        sql`${payments.appointmentId} is null and ${payments.orderId} is null and ${payments.boardingId} is null`,
        eq(payments.status, "pagato"), sql`${payments.kind} <> 'rimborso'`,
        sql`(${payments.customerId} = ${linked.customerId} or ${payments.customerId} is null)`,
        sql`${payments.amountCents} <= ${linked.remaining}`,
        paymentId ? eq(payments.id, paymentId) : undefined,
      )).orderBy(desc(payments.paidAt), desc(payments.id)).limit(100);
  });
  res.json(rows);
}));

/** Riconcilia un incasso generico già ricevuto senza crearne un secondo. */
r.post("/payments/:id/link", requirePerm("pagamenti"), h(async (req, res) => {
  z.object({ confirmed: z.literal(true) }).parse(req.body);
  const target = linkTargetSchema.parse(req.body), paymentId = id(req.params.id);
  const updated = await db.transaction(async tx => {
    const linked = await lockLinkTarget(tx, target);
    const [payment] = await tx.select().from(payments).where(eq(payments.id, paymentId)).for("update");
    if (!payment) throw new HttpError(404, "Incasso non trovato.");
    if (payment.appointmentId || payment.orderId || payment.boardingId || payment.status !== "pagato" || payment.kind === "rimborso") throw new HttpError(409, "Il movimento non è un incasso libero collegabile.");
    if (payment.customerId != null && payment.customerId !== linked.customerId) throw new HttpError(409, "Il movimento appartiene a un altro cliente.");
    if (payment.amountCents > linked.remaining) throw new HttpError(409, "Il movimento supera il residuo attuale. Aggiorna il sospeso.");
    const [result] = await tx.update(payments).set({
      appointmentId: target.appointmentId ?? null, boardingId: target.boardingId ?? null, customerId: linked.customerId,
    }).where(eq(payments.id, paymentId)).returning();
    return result;
  });
  await audit(req, "link_existing_payment", "payment", paymentId, target);
  res.json(updated);
}));

const manualPayment = z.object({
  enforceOutstanding: z.boolean().optional(),
  appointmentId: z.number().int().positive().nullable().optional(), orderId: z.number().int().positive().nullable().optional(),
  boardingId: z.number().int().positive().nullable().optional(), customerId: z.number().int().positive().nullable().optional(),
  kind: z.enum(["acconto", "saldo", "totale", "parziale", "rimborso"]),
  method: z.enum(["contanti", "pos", "satispay", "bonifico_istantaneo", "bonifico", "online", "altro"]), methodLabel: zOptStr(60),
  amountCents: z.number().int().positive().max(10_000_000), note: zOptStr(1000), paidDate: zDay.optional(), reason: zOptStr(160),
}).superRefine((data, ctx) => {
  if ([data.appointmentId, data.orderId, data.boardingId].filter(Boolean).length > 1) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Collega il pagamento a un solo appuntamento, ordine o soggiorno." });
  }
  if (data.enforceOutstanding && (![data.appointmentId, data.orderId, data.boardingId].some(Boolean) || data.kind === "rimborso")) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Un incasso da sospeso deve essere collegato a una sola attività e non può essere un rimborso." });
  }
});

/** Registrazione incasso in negozio. Previene doppioni identici registrati a pochi secondi di distanza. */
r.post("/payments", requirePerm("pagamenti"), h(async (req, res) => {
  const d = manualPayment.parse(req.body);
  const transferPending = d.method === "bonifico" && d.kind !== "rimborso";
  let confirmedAppointmentId: number | null = null;
  const p = await db.transaction(async (tx) => {
    let customerId = d.customerId ?? null;
    if (d.appointmentId) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(777, ${d.appointmentId}::int)`);
      const [a] = await tx.select().from(appointments).where(eq(appointments.id, d.appointmentId)).for("update");
      if (!a) throw new HttpError(404, "Appuntamento non trovato");
      customerId = a.customerId;
      if (d.enforceOutstanding && (d.kind === "rimborso" || !["confermata", "completata", "attesa_pagamento"].includes(a.status) || d.amountCents > (a.finalPriceCents ?? a.estimatedPriceCents ?? 0) - await paidTotal(a.id, tx))) throw new HttpError(409, "Il residuo dell’appuntamento è cambiato. Aggiorna i sospesi prima di incassare.");
      if (d.kind === "rimborso" && d.amountCents > (await paidTotal(a.id, tx))) throw new HttpError(400, "Il rimborso supera quanto incassato");
    }
    if (d.orderId) {
      const [o] = await tx.select().from(orders).where(eq(orders.id, d.orderId)).for("update");
      if (!o) throw new HttpError(404, "Ordine non trovato");
      if (d.enforceOutstanding && (d.kind === "rimborso" || o.status === "annullato" || d.amountCents > o.totalCents - await paidAmountFor("orderId", o.id, tx))) throw new HttpError(409, "Il residuo dell’ordine è cambiato. Aggiorna i sospesi prima di incassare.");
      customerId = o.customerId;
      if (d.kind === "rimborso" && d.amountCents > await paidAmountFor("orderId", o.id, tx)) throw new HttpError(400, "Il rimborso supera quanto incassato.");
    }
    if (d.boardingId) {
      const [boarding] = (await tx.execute(sql`select id, customer_id, price_cents, status from boarding_requests where id = ${d.boardingId} for update`)).rows as any[];
      if (!boarding) throw new HttpError(404, "Soggiorno non trovato.");
      if (d.enforceOutstanding && (d.kind === "rimborso" || !["confermata", "in_corso", "completata"].includes(boarding.status) || d.amountCents > (boarding.price_cents ?? 0) - await paidAmountFor("boardingId", d.boardingId, tx))) throw new HttpError(409, "Il residuo della pensione è cambiato. Aggiorna i sospesi prima di incassare.");
      customerId = boarding.customer_id;
      if (d.kind === "rimborso" && d.amountCents > await paidAmountFor("boardingId", d.boardingId, tx)) throw new HttpError(400, "Il rimborso supera quanto incassato.");
    }
    if (d.enforceOutstanding && transferPending) {
      const [pending] = await tx.select({ id: payments.id }).from(payments).where(and(
        eq(payments.status, "in_attesa"), eq(payments.method, "bonifico"),
        d.appointmentId ? eq(payments.appointmentId, d.appointmentId) : d.orderId ? eq(payments.orderId, d.orderId) : eq(payments.boardingId, d.boardingId!),
      )).limit(1);
      if (pending) throw new HttpError(409, "Esiste già un bonifico da verificare per questa attività. Verificalo nei movimenti prima di registrarne un altro.");
    }
    const [dup] = await tx.select({ id: payments.id }).from(payments).where(and(
      eq(payments.amountCents, d.amountCents), eq(payments.method, d.method), eq(payments.kind, d.kind),
      d.appointmentId ? eq(payments.appointmentId, d.appointmentId) : sql`${payments.appointmentId} is null`,
      d.orderId ? eq(payments.orderId, d.orderId) : sql`${payments.orderId} is null`,
      d.boardingId ? eq(payments.boardingId, d.boardingId) : sql`${payments.boardingId} is null`,
      customerId ? eq(payments.customerId, customerId) : sql`${payments.customerId} is null`,
      sql`${payments.status} <> 'annullato'`,
      gte(payments.createdAt, new Date(Date.now() - 60_000)),
    ));
    if (dup) throw new HttpError(409, "Pagamento identico appena registrato: possibile doppio inserimento");
    const paidAt = d.paidDate ? romeToDate(d.paidDate, "12:00") : new Date();
    const { paidDate, enforceOutstanding: _enforceOutstanding, ...rest } = d;
    const [row] = await tx.insert(payments).values({ ...rest, customerId, status: transferPending ? "in_attesa" : "pagato", paidAt: transferPending ? null : paidAt, createdBy: req.user!.id }).returning();
    if (transferPending) return row;
    // rimborso: storno proporzionale dei punti fedeltà accreditati
    if (d.kind === "rimborso" && (d.appointmentId || d.orderId)) {
      const ref = d.appointmentId ? { appointmentId: d.appointmentId } : { orderId: d.orderId! };
      const [{ paid }] = await tx.select({ paid: sql<number>`coalesce(sum(case when kind='rimborso' then 0 else amount_cents end),0)::int` }).from(payments)
        .where(and(d.appointmentId ? eq(payments.appointmentId, d.appointmentId) : eq(payments.orderId, d.orderId!), eq(payments.status, "pagato")));
      await reverseFor(ref, d.amountCents, paid, `Storno per rimborso di ${(d.amountCents / 100).toFixed(2)} €`, req.user!.id, tx);
    }
    if (d.appointmentId) {
      await logEvent(tx, d.appointmentId, req.user!.id, "pagamento_" + d.kind, null, null, { amountCents: d.amountCents, method: d.method });
      // se era in attesa di pagamento e ora è coperto, conferma
      const [a] = await tx.select().from(appointments).where(eq(appointments.id, d.appointmentId));
      const due = a.paymentMode === "saldo" ? (a.finalPriceCents ?? a.estimatedPriceCents ?? 0) : (a.depositCents ?? 0);
      if (a.status === "attesa_pagamento" && (await paidTotal(a.id, tx)) >= due) {
        await tx.update(appointments).set({ status: "confermata", updatedAt: new Date() }).where(eq(appointments.id, a.id));
        await logEvent(tx, a.id, req.user!.id, "conferma_pagamento", "attesa_pagamento", "confermata");
        await notifyAppointmentConfirmed(a.id, tx);
        confirmedAppointmentId = a.id;
      }
    }
    if (d.orderId && d.kind !== "rimborso") {
      const [order] = await tx.select().from(orders).where(eq(orders.id, d.orderId));
      if (order.status === "annullato") throw new HttpError(409, "Non si può incassare un ordine annullato.");
      if (await paidAmountFor("orderId", order.id, tx) >= order.totalCents) {
        await commitStock(tx, order.id, req.user!.id, order.channel === "negozio" ? "vendita_negozio" : "vendita");
        if (order.status === "in_attesa") await tx.update(orders).set({
          status: order.channel === "negozio" ? "completato" : "pagato", updatedAt: new Date(),
        }).where(eq(orders.id, order.id));
        await tx.update(payments).set({ status: "annullato", note: "Saldo registrato con altro movimento: bonifico non più richiesto." })
          .where(and(eq(payments.orderId, order.id), eq(payments.method, "bonifico"), eq(payments.status, "in_attesa")));
      }
    }
    return row;
  });
  await audit(req, "create", "payment", p.id, d);
  kickQueue();
  if (confirmedAppointmentId) await pushAppointmentConfirmed(confirmedAppointmentId);
  if (p.appointmentId) await scheduleOneSignalReminder(p.appointmentId);
  res.status(201).json(p);
}));

/** Annullamento di una registrazione errata (non si cancella: resta tracciata). */
r.post("/payments/:id/void", requireAdmin, h(async (req, res) => {
  const { reason } = z.object({ reason: z.string().trim().min(3).max(500) }).parse(req.body);
  const p = await db.transaction(async (tx) => {
    const [p] = await tx.update(payments).set({ status: "annullato", note: sql`coalesce(${payments.note} || E'\n', '') || ${"ANNULLATO: " + reason}` })
      .where(and(eq(payments.id, id(req.params.id)), eq(payments.status, "pagato"))).returning();
    if (!p) throw new HttpError(400, "Pagamento non annullabile");
    if (p.kind !== "rimborso" && (p.appointmentId || p.orderId)) {
      const ref = p.appointmentId ? { appointmentId: p.appointmentId } : { orderId: p.orderId! };
      const [{ rest }] = await tx.select({ rest: sql<number>`coalesce(sum(case when kind='rimborso' then 0 else amount_cents end),0)::int` }).from(payments)
        .where(and(p.appointmentId ? eq(payments.appointmentId, p.appointmentId) : eq(payments.orderId, p.orderId!), eq(payments.status, "pagato")));
      await reverseFor(ref, p.amountCents, rest + p.amountCents, `Storno per pagamento annullato #${p.id}`, req.user!.id, tx);
    }
    return p;
  });
  await audit(req, "void", "payment", p.id, { reason });
  res.json(p);
}));

/** Importi ancora da incassare: appuntamenti completati/confermati e ordini non saldati. */
r.get("/outstanding", requirePerm("incassi"), requireNonOperator, h(async (_req, res) => res.json(await getOutstanding())));

r.get("/payment-methods", requirePerm("pagamenti", "incassi"), h(async (_req, res) => {
  const s = await getSettings();
  res.json({ custom: s.payments.customMethods });
}));

// ---------- self-service ----------
r.use("/selfservice", crud({
  table: selfserviceIncomes, entity: "selfservice_income", perm: "pagamenti", filters: ["station", "method", "category"],
  order: [{ col: "incomeDate", dir: "desc" }, { col: "id", dir: "desc" }],
  schema: z.object({
    incomeDate: zDay, station: z.string().trim().min(1).max(60), amountCents: z.number().int().positive().max(10_000_000),
    method: z.enum(["contanti", "pos", "satispay", "bonifico_istantaneo", "bonifico", "altro"]).default("contanti"),
    category: zOptStr(60), note: zOptStr(1000),
  }),
  afterSave: async () => {},
}));

r.get("/selfservice-summary", requirePerm("incassi", "pagamenti"), requireNonOperator, h(async (req, res) => {
  const q = z.object({ from: zDay, to: zDay }).parse(req.query);
  const where = and(gte(selfserviceIncomes.incomeDate, q.from), lte(selfserviceIncomes.incomeDate, q.to));
  const [byStation, byDay, [tot]] = await Promise.all([
    db.select({ station: selfserviceIncomes.station, cents: sql<number>`sum(${selfserviceIncomes.amountCents})::int` }).from(selfserviceIncomes).where(where).groupBy(selfserviceIncomes.station),
    db.select({ day: selfserviceIncomes.incomeDate, cents: sql<number>`sum(${selfserviceIncomes.amountCents})::int` }).from(selfserviceIncomes).where(where).groupBy(selfserviceIncomes.incomeDate).orderBy(asc(selfserviceIncomes.incomeDate)),
    db.select({ cents: sql<number>`coalesce(sum(${selfserviceIncomes.amountCents}),0)::int` }).from(selfserviceIncomes).where(where),
  ]);
  res.json({ totalCents: tot.cents, byStation, byDay });
}));

// ---------- fidelity card ----------
r.get("/loyalty/cards", requirePerm("fidelity"), h(async (req, res) => {
  const { page, pageSize, offset } = paging(req);
  const q = String(req.query.q || "").trim();
  const digits = memberPhone(q);
  const name = sql<string>`coalesce(nullif(concat_ws(' ', ${users.firstName}, ${users.lastName}), ''), concat_ws(' ', ${privacyContacts.firstName}, ${privacyContacts.lastName}))`;
  const where = and(eq(loyaltyCards.active, true), q ? or(
    ilike(loyaltyCards.code, `%${q}%`), sql`${name} ilike ${`%${q}%`}`,
    ilike(users.email, `%${q}%`), ilike(privacyContacts.email, `%${q}%`),
    digits.length >= 3 ? sql`(${memberPhoneSql(users.phone)} like ${`%${digits}%`} or ${memberPhoneSql(privacyContacts.phone)} like ${`%${digits}%`})` : undefined,
    sql`exists(select 1 from loyalty_cards previous where previous.merged_into_card_id = ${loyaltyCards.id} and previous.code ilike ${`%${q}%`})`,
  ) : undefined);
  const rows = await db.select({ c: loyaltyCards, name, email: sql`coalesce(${users.email}, ${privacyContacts.email})`, phone: sql`coalesce(${users.phone}, ${privacyContacts.phone})` })
    .from(loyaltyCards).leftJoin(users, eq(users.id, loyaltyCards.customerId)).leftJoin(privacyContacts, eq(privacyContacts.id, loyaltyCards.contactId))
    .where(where).orderBy(desc(loyaltyCards.points)).limit(pageSize).offset(offset);
  res.json({ rows: rows.map((x) => ({ ...x.c, name: x.name, email: x.email, phone: x.phone })), page, pageSize });
}));

/** Rettifica manuale motivata (+/-). */
r.post("/loyalty/adjust", requirePerm("fidelity"), h(async (req, res) => {
  const d = z.object({ points: z.number().int().min(-100_000).max(100_000).refine((n) => n !== 0), reason: z.string().trim().min(3).max(160) }).and(cardTarget).parse(req.body);
  const out = await db.transaction(async (tx) => {
    const card = await resolveCard(d, tx);
    await adjust(card.id, d.points, d.reason, req.user!.id, tx);
    const [c] = await tx.select().from(loyaltyCards).where(eq(loyaltyCards.id, card.id));
    return c;
  });
  await audit(req, "loyalty_adjust", "loyalty_card", out.id, d);
  res.json(out);
}));

/** Utilizzo punti: premio, sconto su un appuntamento, sconto prodotti o credito shop. */
r.post("/loyalty/redeem", requirePerm("fidelity", "pagamenti"), h(async (req, res) => {
  const d = z.object({
    points: z.number().int().positive().optional(), rewardId: z.number().int().positive().optional(),
    appointmentId: z.number().int().positive().optional(), note: zOptStr(160),
  }).and(cardTarget).parse(req.body);
  const s = await getSettings();
  const out = await db.transaction(async (tx) => {
    const card = await resolveCard(d, tx);
    let points = d.points ?? 0, valueCents: number | null = null, reason = d.note || "Utilizzo punti";
    if (d.rewardId) {
      const [rw] = await tx.select().from(loyaltyRewards).where(and(eq(loyaltyRewards.id, d.rewardId), eq(loyaltyRewards.active, true)));
      if (!rw) throw new HttpError(404, "Premio non disponibile");
      points = rw.pointsCost; valueCents = rw.valueCents ?? null; reason = `Premio: ${rw.name}`;
    } else {
      if (!s.loyalty.pointValueCents) throw new HttpError(400, "Imposta prima il valore di un punto in Impostazioni → Fidelity");
      if (points < (s.loyalty.minRedeemPoints || 0)) throw new HttpError(400, `Minimo ${s.loyalty.minRedeemPoints} punti`);
      valueCents = points * s.loyalty.pointValueCents;
    }
    if (d.appointmentId) {
      const [a] = await tx.select().from(appointments).where(and(eq(appointments.id, d.appointmentId), eq(appointments.customerId, card.customerId ?? 0)));
      if (!a) throw new HttpError(404, "Appuntamento non trovato");
      const price = a.finalPriceCents ?? a.estimatedPriceCents;
      if (price == null) throw new HttpError(400, "Imposta prima il prezzo dell'appuntamento");
      if (valueCents && valueCents > price) throw new HttpError(400, "Lo sconto supera il prezzo del servizio");
      if (valueCents) {
        await tx.update(appointments).set({ finalPriceCents: price - valueCents, updatedAt: new Date() }).where(eq(appointments.id, a.id));
        await logEvent(tx, a.id, req.user!.id, "sconto_punti", null, null, { points, valueCents });
      }
    }
    const t = await redeem(card.id, points, reason, { appointmentId: d.appointmentId ?? null, valueCents, createdBy: req.user!.id }, tx);
    const [c] = await tx.select().from(loyaltyCards).where(eq(loyaltyCards.id, card.id));
    return { card: c, transaction: t };
  });
  await audit(req, "loyalty_redeem", "loyalty_card", out.card.id, d);
  res.json(out);
}));

/** Proroga manuale della scadenza (tutti i lotti della tessera o uno solo). */
r.post("/loyalty/extend", requirePerm("fidelity"), h(async (req, res) => {
  const d = z.object({ newDate: zDay, reason: z.string().trim().min(3).max(160), lotId: z.number().int().positive().optional() }).and(cardTarget).parse(req.body);
  const card = await resolveCard(d);
  const n = await extendExpiry(card.id, romeToDate(d.newDate, "23:59"), d.reason, req.user!.id, d.lotId);
  await audit(req, "loyalty_extend", "loyalty_card", card.id, d);
  res.json({ updatedLots: n });
}));

r.get("/loyalty/cards/:customerId", requirePerm("fidelity"), h(async (req, res) => {
  const card = await ensureCard(id(req.params.customerId));
  const [tx, exp] = await Promise.all([
    db.select().from(loyaltyTransactions).where(eq(loyaltyTransactions.cardId, card.id)).orderBy(desc(loyaltyTransactions.id)).limit(200),
    upcomingExpiries(card.id),
  ]);
  res.json({ card, transactions: tx, expiries: exp });
}));

r.use("/loyalty/rewards", crud({
  table: loyaltyRewards, entity: "loyalty_reward", perm: "fidelity", order: [{ col: "pointsCost", dir: "asc" }],
  schema: z.object({
    name: z.string().trim().min(1).max(120), description: zOptStr(1000), pointsCost: z.number().int().positive(), active: z.boolean().default(true),
    rewardType: z.enum(["premio", "sconto_servizi", "sconto_prodotti", "credito_shop"]).default("premio"), valueCents: z.number().int().min(0).nullable().optional(),
  }),
}));

export default r;
