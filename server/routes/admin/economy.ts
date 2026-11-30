import { Router } from "express";
import multer from "multer";
import crypto from "node:crypto";
import { z } from "zod";
import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { db } from "../../db";
import {
  expenses, expenseItems, operatorCostProfiles, operators, productVariants, products, services, stockMovements,
  suppliers, staffSettlements, recurringExpenseTemplates,
} from "../../../shared/schema";
import { requireAdmin } from "../../auth";
import { audit } from "../../services/audit";
import { getFinancialSummary, getOutstanding } from "../../services/accounting";
import { sendPdf, sendXlsx, type Sheet } from "../../services/exporter";
import { addDays, romeToDate, todayRome } from "../../time";
import { deleteStored, readStored, storePrivateUpload } from "../../services/storage";
import { h, HttpError, id, toCsv, zDay, zOptStr } from "../../util";

const r = Router();
r.use(requireAdmin);
const expenseAttachmentUpload = multer({
  storage: multer.memoryStorage(), limits: { fileSize: 5_000_000, files: 1 },
  fileFilter: (_req, file, cb) => cb(null, ["application/pdf", "image/jpeg", "image/png", "image/webp"].includes(file.mimetype)),
});

const filtersSchema = z.object({
  from: zDay, to: zDay,
  channel: z.enum(["toelettatura", "selfservice", "shop", "shop_online", "shop_negozio", "pensione", "altro"]).optional(),
  method: z.string().trim().max(30).optional(),
  q: z.string().trim().max(120).optional(),
  serviceId: z.coerce.number().int().positive().optional(),
  operatorId: z.coerce.number().int().positive().optional(),
  supplierId: z.coerce.number().int().positive().optional(),
  category: z.string().trim().max(80).optional(),
}).refine((v) => v.from <= v.to, { message: "La data iniziale deve precedere quella finale" });

function requestHash(value: unknown) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function getExpenses(from?: string, to?: string) {
  const rows = await db.select({
    expense: expenses,
    supplierName: suppliers.name,
    operatorName: operators.name,
  }).from(expenses)
    .leftJoin(suppliers, eq(suppliers.id, expenses.supplierId))
    .leftJoin(operators, eq(operators.id, expenses.operatorId))
    .where(and(from ? gte(expenses.expenseDate, from) : undefined, to ? lte(expenses.expenseDate, to) : undefined))
    .orderBy(desc(expenses.expenseDate), desc(expenses.id)).limit(500);
  const ids = rows.filter((x) => x.expense.sourceType === "acquisto").map((x) => x.expense.id);
  const items = ids.length ? await db.select().from(expenseItems).where(inArray(expenseItems.expenseId, ids)) : [];
  return rows.map((row) => ({
    ...safeExpense(row.expense),
    supplierName: row.supplierName,
    operatorName: row.operatorName,
    items: items.filter((item) => item.expenseId === row.expense.id),
  }));
}

function safeExpense<T extends { attachmentStorageKey?: string | null }>(row: T) {
  const { attachmentStorageKey, ...safe } = row;
  return { ...safe, hasAttachment: !!attachmentStorageKey };
}

async function getLedger(filter: z.infer<typeof filtersSchema>) {
  const from = filter.from, toExclusive = addDays(filter.to, 1);
  const result = await db.execute(sql`
    select day::text, source, source_id as "sourceId", description, category, direction, status,
      amount_cents as "amountCents", method, operator_id as "operatorId", operator_name as "operatorName",
      service_id as "serviceId", channel,
      due_date::text as "dueDate", supplier_id as "supplierId", supplier_name as "supplierName", operation_id as "operationId"
    from (
      select (coalesce(p.paid_at,p.created_at) at time zone 'Europe/Rome')::date as day,
        'pagamento'::text as source, p.id::text as source_id,
        coalesce(p.reason, case when p.kind='rimborso' then 'Rimborso' else 'Pagamento' end)::text as description,
        case when p.order_id is not null then 'Shop' when p.boarding_id is not null then 'Pensione' when p.appointment_id is not null then 'Toelettatura servita' else 'Altro' end::text as category,
        case when p.kind='rimborso' then 'uscita' else 'entrata' end::text as direction,
        p.status::text as status,
        p.amount_cents::int as amount_cents, p.method::text as method,
        a.operator_id::int as operator_id, op.name::text as operator_name, a.service_id::int as service_id, o.channel::text as channel,
        null::date as due_date, null::int as supplier_id, null::text as supplier_name,
        coalesce('ordine:'||p.order_id::text, 'app:'||p.appointment_id::text, 'pensione:'||p.boarding_id::text, 'altro:'||p.id::text)::text as operation_id
      from payments p left join appointments a on a.id=p.appointment_id left join operators op on op.id=a.operator_id left join orders o on o.id=p.order_id
      where p.status='pagato' and coalesce(p.paid_at,p.created_at) >= ${romeToDate(from, "00:00")}
        and coalesce(p.paid_at,p.created_at) < ${romeToDate(toExclusive, "00:00")}
      union all
      select ss.income_date as day, 'self-service', ss.id::text,
        coalesce(nullif(ss.note,''),'Incasso self-service'), coalesce(nullif(ss.category,''),'Self-service'),
        'entrata', 'pagato', ss.amount_cents, ss.method, null::int, null::text, null::int, null::text,
        null::date, null::int, null::text, ('selfservice:'||ss.id::text)::text
      from selfservice_incomes ss where ss.income_date >= ${from} and ss.income_date < ${toExclusive}
      union all
      select e.expense_date, case when e.source_type='acquisto' then 'acquisto' else 'spesa' end, e.id::text,
        e.description, e.category, case when e.status='pagata' then 'uscita' when e.status='annullata' then 'annullata' else 'debito' end,
        e.status, e.amount_cents, e.payment_method, e.operator_id, eo.name::text, null::int, null::text,
        e.due_date, e.supplier_id, su.name::text, null::text
      from expenses e left join suppliers su on su.id=e.supplier_id left join operators eo on eo.id=e.operator_id
      where e.expense_date >= ${from} and e.expense_date < ${toExclusive}
      union all
      select coalesce(s.paid_at,s.week_end)::date, 'liquidazione_operatore', s.id::text,
        'Liquidazione operatore', 'Compensi collaboratori',
        case when s.status='pagato' then 'uscita' else 'debito' end, s.status, s.total_cents, s.paid_method,
        s.operator_id, so.name::text, null::int, null::text, null::date, null::int, null::text, null::text
      from staff_settlements s left join operators so on so.id=s.operator_id
      where s.status <> 'annullata' and coalesce(s.paid_at,s.week_end)::date >= ${from}
        and coalesce(s.paid_at,s.week_end)::date < ${toExclusive}
    ) ledger
    order by day desc, source, source_id desc
  `);
  return (result.rows as any[]).filter((row) =>
    (!filter.method || row.method === filter.method) &&
    (!filter.category || row.category === filter.category) &&
    (!filter.q || [row.description, row.category, row.source, row.sourceId, row.operatorName, row.supplierName].filter(Boolean).join(" ").toLocaleLowerCase("it-IT").includes(filter.q.toLocaleLowerCase("it-IT"))) &&
    (!filter.operatorId || Number(row.operatorId) === filter.operatorId) &&
    (!filter.supplierId || Number(row.supplierId) === filter.supplierId) &&
    (!filter.serviceId || Number(row.serviceId) === filter.serviceId) &&
    (!filter.channel ||
      (filter.channel === "toelettatura" && row.category === "Toelettatura servita") ||
      (filter.channel === "selfservice" && row.category === "Self-service") ||
      (filter.channel === "shop" && row.category === "Shop") ||
      (filter.channel === "shop_online" && row.category === "Shop" && row.channel === "online") ||
      (filter.channel === "shop_negozio" && row.category === "Shop" && row.channel === "negozio") ||
      (filter.channel === "pensione" && row.category === "Pensione") ||
      (filter.channel === "altro" && !["Toelettatura servita", "Shop", "Pensione", "Self-service"].includes(row.category))) &&
    row.status !== "annullata",
  ).map((row) => ({ ...row, amountCents: Number(row.amountCents) }));
}

async function dashboard(filter: z.infer<typeof filtersSchema>) {
  const [income, outstanding, expensesInPeriod, ledger, marginRows, activityCounts] = await Promise.all([
    getFinancialSummary({ ...filter, search: filter.q }),
    getOutstanding(),
    getExpenses(filter.from, filter.to),
    getLedger(filter),
    db.execute(sql`
      select coalesce(sum(greatest(0, oi.qty*oi.unit_price_cents-oi.line_discount_cents) - oi.qty*oi.unit_cost_cents_snapshot),0)::int as margin,
        count(*)::int as lines
      from order_items oi join orders o on o.id=oi.order_id left join products product on product.id=oi.product_id
      where oi.item_type='product' and oi.unit_cost_cents_snapshot is not null
        and o.status in ('pagato','completato')
        and o.created_at >= ${romeToDate(filter.from, "00:00")}
        and o.created_at < ${romeToDate(addDays(filter.to,1), "00:00")}
        and (${filter.channel ?? null}::text is null or ${filter.channel ?? null} in ('shop','shop_online','shop_negozio'))
        and (${filter.channel !== "shop_online"} or o.channel='online')
        and (${filter.channel !== "shop_negozio"} or o.channel='negozio')
        and (${filter.category ?? null}::text is null or coalesce(nullif(trim(oi.category),''), case when oi.item_type='service' then 'Toelettatura servita' else 'Shop' end)=${filter.category ?? null})
        and (${filter.serviceId ?? null}::int is null or oi.service_id=${filter.serviceId ?? null})
        and (${filter.operatorId ?? null}::int is null)
        and (${filter.supplierId ?? null}::int is null or product.supplier_id=${filter.supplierId ?? null})
        and (${filter.method ?? null}::text is null or exists (select 1 from payments mp where mp.order_id=o.id and mp.status='pagato' and mp.method=${filter.method ?? null}))
        and not exists (select 1 from payments p where p.order_id=o.id and p.kind='rimborso' and p.status='pagato')
    `),
    db.execute(sql`
      select
        (select count(*) from appointments a
          where a.start_at >= ${romeToDate(filter.from, "00:00")}
            and a.start_at < ${romeToDate(addDays(filter.to,1), "00:00")}
            and a.status not in ('annullata','rifiutata')
            and (${filter.operatorId ?? null}::int is null or a.operator_id=${filter.operatorId ?? null})
            and (${filter.serviceId ?? null}::int is null or a.service_id=${filter.serviceId ?? null})
            and (${!filter.channel || filter.channel === "toelettatura"}))::int as appointments,
        (select count(*) from boarding_requests b
          where b.start_date >= ${filter.from} and b.start_date <= ${filter.to}
            and b.status not in ('annullata','rifiutata')
            and (${!filter.channel || filter.channel === "pensione"}))::int as boarding,
        (select count(*) from selfservice_incomes ss
          where ss.income_date >= ${filter.from} and ss.income_date <= ${filter.to}
            and (${!filter.channel || filter.channel === "selfservice"})
            and (${filter.method ?? null}::text is null or ss.method=${filter.method ?? null}))::int as selfservice
    `),
  ]);
  const costRows = ledger.filter((row: any) => ["spesa", "acquisto", "liquidazione_operatore"].includes(row.source));
  const manualPaidCents = costRows.filter((row: any) => ["spesa", "acquisto"].includes(row.source) && row.direction === "uscita").reduce((sum: number, row: any) => sum + row.amountCents, 0);
  const operatorPaidCents = costRows.filter((row: any) => row.source === "liquidazione_operatore" && row.direction === "uscita").reduce((sum: number, row: any) => sum + row.amountCents, 0);
  const payablesCents = costRows.filter((row: any) => row.direction === "debito").reduce((sum: number, row: any) => sum + row.amountCents, 0);
  const overduePayablesCents = costRows.filter((row: any) => row.direction === "debito" && row.dueDate && row.dueDate < todayRome()).reduce((sum: number, row: any) => sum + row.amountCents, 0);
  const operations = new Set(ledger.filter((row: any) => row.direction === "entrata" && row.operationId).map((row: any) => row.operationId)).size;
  const counts = (activityCounts.rows as any[])[0] || {};
  const sales = operations ? new Set(ledger.filter((row: any) => row.source === "pagamento" && row.category === "Shop" && row.direction === "entrata" && row.operationId).map((row: any) => row.operationId)).size : 0;
  const margin = (marginRows.rows as any[])[0] || {};
  const marginProductLines = Number(margin.lines || 0);
  const paidOperatingCosts = manualPaidCents + operatorPaidCents;
  const incomeCents = Number(income.totalReceivedCents || 0);
  const byCostOperator = Object.values(costRows.filter((row: any) => row.operatorId).reduce((acc: any, row: any) => {
    const key = String(row.operatorId);
    acc[key] ||= { id: row.operatorId, name: row.operatorName || "Operatore", paidCents: 0, dueCents: 0 };
    if (row.direction === "uscita") acc[key].paidCents += row.amountCents;
    if (row.direction === "debito") acc[key].dueCents += row.amountCents;
    return acc;
  }, {}));
  const byCostSupplier = Object.values(costRows.filter((row: any) => row.supplierId).reduce((acc: any, row: any) => {
    const key = String(row.supplierId);
    acc[key] ||= { id: row.supplierId, name: row.supplierName || "Fornitore", paidCents: 0, dueCents: 0 };
    if (row.direction === "uscita") acc[key].paidCents += row.amountCents;
    if (row.direction === "debito") acc[key].dueCents += row.amountCents;
    return acc;
  }, {}));
  return {
    from: filter.from, to: filter.to, income,
    totals: {
      receivedCents: incomeCents, paidExpensesCents: paidOperatingCosts,
       manualExpensesCents: manualPaidCents, operatorSettlementsPaidCents: operatorPaidCents,
      netManagedCents: incomeCents - paidOperatingCosts,
      receivablesCents: Number(outstanding.totalCents || 0),
       payablesCents, overduePayablesCents,
       averageReceiptCents: operations ? Math.round(incomeCents / operations) : null,
      productMarginCents: marginProductLines ? Number(margin.margin || 0) : null,
      productMarginLines: marginProductLines,
       operationCount: operations,
       appointmentCount: Number(counts.appointments || 0),
       boardingCount: Number(counts.boarding || 0),
       selfserviceCount: Number(counts.selfservice || 0),
       salesCount: sales,
    },
    byExpenseCategory: Object.values(costRows.filter((row: any) => row.direction === "uscita" && ["spesa", "acquisto"].includes(row.source)).reduce((acc: any, row: any) => { acc[row.category] ||= { category: row.category, cents: 0 }; acc[row.category].cents += row.amountCents; return acc; }, {})),
    byCostOperator, byCostSupplier,
    expenses: expensesInPeriod,
    ledger,
    receivables: outstanding,
    note: "Riepilogo gestionale interno: non sostituisce contabilità fiscale, fatturazione o parere del commercialista.",
  };
}

r.get("/economic-dashboard", h(async (req, res) => {
  const filter = filtersSchema.parse(req.query);
  res.set("Cache-Control", "no-store").json(await dashboard(filter));
}));

r.get("/economic-dashboard/export", h(async (req, res) => {
  const filter = filtersSchema.parse(req.query);
  const report = await dashboard(filter);
  const rows = report.ledger.map((row: any) => ({
    data: row.day, fonte: row.source, descrizione: row.description, categoria: row.category,
    stato: row.status, direzione: row.direction, importo_euro: ((row.direction === "uscita" ? -row.amountCents : row.amountCents) / 100).toFixed(2),
    metodo: row.method || "",
  }));
  const format = String(req.query.format || "csv");
  if (format === "csv") {
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="prima-nota-${filter.from}-${filter.to}.csv"`);
    return res.send(toCsv(rows));
  }
  const sheets: Sheet[] = [
    { name: "Prima nota", columns: [
      { key: "data", label: "Data", width: 12 }, { key: "fonte", label: "Fonte", width: 18 },
      { key: "descrizione", label: "Descrizione", width: 30 }, { key: "categoria", label: "Categoria", width: 22 },
      { key: "stato", label: "Stato", width: 12 }, { key: "direzione", label: "Entrata/Uscita", width: 15 },
      { key: "amountCents", label: "Importo", money: true, width: 12 }, { key: "method", label: "Metodo", width: 16 },
    ], rows: report.ledger.map((row: any) => ({ ...row, amountCents: row.direction === "uscita" ? -row.amountCents : row.amountCents })), },
    { name: "Entrate categoria", columns: [{ key: "category", label: "Categoria", width: 24 }, { key: "cents", label: "Incassato", money: true, width: 14 }], rows: report.income.byCategory.map((x: any) => ({ category: x.category, cents: x.cents })) },
    { name: "Spese", columns: [{ key: "description", label: "Descrizione", width: 28 }, { key: "category", label: "Categoria", width: 18 }, { key: "expenseDate", label: "Data", width: 12 }, { key: "status", label: "Stato", width: 12 }, { key: "amountCents", label: "Importo", money: true, width: 12 }], rows: report.expenses },
  ];
  if (format === "xlsx") return sendXlsx(res, `gestione-economica-${filter.from}-${filter.to}`, sheets);
  if (format === "pdf") return sendPdf(res, `gestione-economica-${filter.from}-${filter.to}`, "Prima nota e riepilogo economico", `Periodo ${filter.from} – ${filter.to}`, sheets, report.note);
  throw new HttpError(400, "Formato export non supportato.");
}));

r.get("/economic-ledger", h(async (req, res) => {
  const filter = filtersSchema.parse(req.query);
  res.json(await getLedger(filter));
}));

r.get("/expenses", h(async (req, res) => {
  const { from, to } = z.object({ from: zDay.optional(), to: zDay.optional() }).parse(req.query);
  res.json(await getExpenses(from, to));
}));

r.post("/expenses/:id/attachment", expenseAttachmentUpload.single("file"), h(async (req, res) => {
  const expenseId = id(req.params.id);
  if (!req.file) throw new HttpError(400, "Carica un PDF o una foto JPG, PNG o WebP fino a 5 MB.");
  const stored = await storePrivateUpload(req.file.buffer, req.file.mimetype, "supplier-documents");
  let previousKey: string | null = null;
  try {
    previousKey = await db.transaction(async (tx) => {
      const [current] = await tx.select().from(expenses).where(eq(expenses.id, expenseId)).for("update");
      if (!current) throw new HttpError(404, "Spesa non trovata.");
      await tx.update(expenses).set({ attachmentStorageKey: stored.key, updatedAt: new Date() }).where(eq(expenses.id, expenseId));
      await audit(req, "attach", "expense_document", expenseId, { previousExists: !!current.attachmentStorageKey, size: stored.size, mime: stored.mime }, tx);
      return current.attachmentStorageKey;
    });
  } catch (error) {
    await deleteStored(stored.key);
    throw error;
  }
  if (previousKey) await deleteStored(previousKey);
  res.json({ ok: true });
}));

r.get("/expenses/:id/attachment", h(async (req, res) => {
  const [expense] = await db.select({ key: expenses.attachmentStorageKey }).from(expenses).where(eq(expenses.id, id(req.params.id)));
  if (!expense) throw new HttpError(404, "Spesa non trovata.");
  if (!expense.key) throw new HttpError(404, "La spesa non ha allegati.");
  const data = await readStored(expense.key);
  if (!data) throw new HttpError(404, "Allegato non disponibile.");
  const isPdf = expense.key.endsWith(".pdf");
  res.set({
    "Content-Type": isPdf ? "application/pdf" : "image/webp",
    "Content-Disposition": `attachment; filename="documento-spesa-${id(req.params.id)}.${isPdf ? "pdf" : "webp"}"`,
    "Cache-Control": "private, no-store, max-age=0",
    "X-Content-Type-Options": "nosniff",
  }).send(data);
}));

r.delete("/expenses/:id/attachment", h(async (req, res) => {
  const expenseId = id(req.params.id);
  const previousKey = await db.transaction(async (tx) => {
    const [previous] = await tx.select({ key: expenses.attachmentStorageKey }).from(expenses).where(eq(expenses.id, expenseId)).for("update");
    if (!previous) throw new HttpError(404, "Spesa non trovata.");
    await tx.update(expenses).set({ attachmentStorageKey: null, updatedAt: new Date() }).where(eq(expenses.id, expenseId));
    return previous.key;
  });
  if (previousKey) await deleteStored(previousKey);
  await audit(req, "detach", "expense_document", expenseId);
  res.json({ ok: true });
}));

const recurringSchema = z.object({
  description: z.string().trim().min(2).max(240),
  category: z.string().trim().min(2).max(80),
  amountCents: z.number().int().positive().max(100_000_000),
  frequency: z.enum(["mensile", "annuale"]).default("mensile"),
  monthOfYear: z.number().int().min(1).max(12).nullable().optional(),
  dayOfMonth: z.number().int().min(1).max(31).default(1),
  startDate: zDay,
  endDate: zDay.nullable().optional(),
  supplierId: z.number().int().positive().nullable().optional(),
  operatorId: z.number().int().positive().nullable().optional(),
  notes: zOptStr(4000),
}).superRefine((d, ctx) => {
  if (d.frequency === "annuale" && d.monthOfYear == null) ctx.addIssue({ code: "custom", message: "Indica il mese della spesa annuale." });
  if (d.frequency === "mensile" && d.monthOfYear != null) ctx.addIssue({ code: "custom", message: "Una spesa mensile non usa un mese fisso." });
  if (d.endDate && d.endDate < d.startDate) ctx.addIssue({ code: "custom", message: "La fine deve seguire l'inizio." });
});

r.get("/expense-recurring", h(async (_req, res) => {
  const rows = await db.select({
    template: recurringExpenseTemplates, supplierName: suppliers.name, operatorName: operators.name,
  }).from(recurringExpenseTemplates)
    .leftJoin(suppliers, eq(suppliers.id, recurringExpenseTemplates.supplierId))
    .leftJoin(operators, eq(operators.id, recurringExpenseTemplates.operatorId))
    .orderBy(asc(recurringExpenseTemplates.active), asc(recurringExpenseTemplates.category), asc(recurringExpenseTemplates.id));
  res.json(rows.map((row) => ({ ...row.template, supplierName: row.supplierName, operatorName: row.operatorName })));
}));

r.post("/expense-recurring", h(async (req, res) => {
  const d = recurringSchema.parse(req.body);
  const [row] = await db.insert(recurringExpenseTemplates).values({ ...d, createdBy: req.user!.id, updatedAt: new Date() }).returning();
  await audit(req, "create", "recurring_expense_template", row.id, d);
  res.status(201).json(row);
}));

r.patch("/expense-recurring/:id", h(async (req, res) => {
  const templateId = id(req.params.id);
  const { active } = z.object({ active: z.boolean() }).parse(req.body);
  const [row] = await db.update(recurringExpenseTemplates).set({ active, updatedAt: new Date() })
    .where(eq(recurringExpenseTemplates.id, templateId)).returning();
  if (!row) throw new HttpError(404, "Costo ricorrente non trovato.");
  await audit(req, "update", "recurring_expense_template", templateId, { active });
  res.json(row);
}));

r.post("/expense-recurring/generate", h(async (req, res) => {
  const { month } = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }).parse(req.body);
  const [year, monthText] = month.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, monthText, 0)).getUTCDate();
  const templates = await db.select().from(recurringExpenseTemplates).where(eq(recurringExpenseTemplates.active, true));
  const result = await db.transaction(async (tx) => {
    const generated: any[] = [];
    let skipped = 0;
    for (const template of templates) {
      if (template.frequency === "annuale" && template.monthOfYear !== monthText) continue;
      const occurrenceDate = `${month}-${String(Math.min(template.dayOfMonth, lastDay)).padStart(2, "0")}`;
      if (occurrenceDate < template.startDate || (template.endDate && occurrenceDate > template.endDate)) continue;
      const occurrenceKey = `${template.id}:${template.frequency === "annuale" ? year : month}`;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${occurrenceKey}))`);
      const [existing] = await tx.select({ id: expenses.id }).from(expenses).where(eq(expenses.occurrenceKey, occurrenceKey));
      if (existing) { skipped++; continue; }
      const payload = { occurrenceKey, templateId: template.id, description: template.description, category: template.category, amountCents: template.amountCents, occurrenceDate };
      const [expense] = await tx.insert(expenses).values({
        description: template.description, category: template.category, amountCents: template.amountCents,
        expenseDate: occurrenceDate, dueDate: occurrenceDate, status: "da_pagare",
        supplierId: template.supplierId, operatorId: template.operatorId, sourceType: "manual",
        notes: template.notes, requestKey: crypto.randomUUID(), payloadHash: requestHash(payload),
        occurrenceKey, createdBy: req.user!.id,
      }).returning();
      await audit(req, "create", "recurring_expense_occurrence", expense.id, { templateId: template.id, occurrenceKey, amountCents: template.amountCents }, tx);
      generated.push(expense.id);
    }
    return { generated, skipped };
  });
  res.json({ created: result.generated.length, skipped: result.skipped });
}));

const expenseSchema = z.object({
  requestKey: z.string().uuid(),
  description: z.string().trim().min(2).max(240),
  category: z.string().trim().min(2).max(80),
  amountCents: z.number().int().positive().max(100_000_000),
  expenseDate: zDay,
  dueDate: zDay.nullable().optional(),
  status: z.enum(["da_pagare", "pagata"]).default("da_pagare"),
  paidAt: zDay.nullable().optional(),
  paymentMethod: z.enum(["contanti", "pos", "bonifico", "bonifico_istantaneo", "satispay", "online", "altro"]).nullable().optional(),
  documentNumber: zOptStr(120),
  supplierId: z.number().int().positive().nullable().optional(),
  operatorId: z.number().int().positive().nullable().optional(),
  notes: zOptStr(4000),
}).superRefine((d, ctx) => {
  if (d.status === "pagata" && (!d.paidAt || !d.paymentMethod)) ctx.addIssue({ code: "custom", message: "Per una spesa già pagata indica data e metodo di pagamento." });
  if (d.dueDate && d.dueDate < d.expenseDate) ctx.addIssue({ code: "custom", message: "La scadenza non può precedere la data della spesa." });
});

r.post("/expenses", h(async (req, res) => {
  const d = expenseSchema.parse(req.body);
  const payloadHash = requestHash(d);
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${d.requestKey}))`);
    const [existing] = await tx.select().from(expenses).where(eq(expenses.requestKey, d.requestKey));
    if (existing) {
      if (existing.payloadHash !== payloadHash) throw new HttpError(409, "Chiave già usata con dati diversi.");
      return { expense: existing, idempotent: true };
    }
    const [row] = await tx.insert(expenses).values({
      ...d, sourceType: d.operatorId ? "operatore" : "manual",
      status: d.status, paidAt: d.status === "pagata" ? d.paidAt : null,
      paymentMethod: d.status === "pagata" ? d.paymentMethod : null,
      payloadHash, createdBy: req.user!.id,
    }).returning();
    await audit(req, "create", "expense", row.id, { ...d, payloadHash }, tx);
    return { expense: row, idempotent: false };
  });
  res.status(result.idempotent ? 200 : 201).json({ ...result, expense: safeExpense(result.expense) });
}));

const purchaseSchema = z.object({
  requestKey: z.string().uuid(),
  supplierId: z.number().int().positive(),
  expenseDate: zDay,
  dueDate: zDay.nullable().optional(),
  status: z.enum(["da_pagare", "pagata"]).default("da_pagare"),
  paidAt: zDay.nullable().optional(),
  paymentMethod: z.enum(["contanti", "pos", "bonifico", "bonifico_istantaneo", "satispay", "online", "altro"]).nullable().optional(),
  documentNumber: zOptStr(120),
  description: z.string().trim().min(2).max(240),
  freightCents: z.number().int().min(0).max(100_000_000).default(0),
  notes: zOptStr(4000),
  items: z.array(z.object({
    productId: z.number().int().positive(),
    variantId: z.number().int().positive().nullable().optional(),
    quantity: z.number().int().positive().max(100_000),
    unitCostCents: z.number().int().min(0).max(100_000_000),
  })).min(1).max(50),
}).superRefine((d, ctx) => {
  if (d.status === "pagata" && (!d.paidAt || !d.paymentMethod)) ctx.addIssue({ code: "custom", message: "Per un acquisto già pagato indica data e metodo di pagamento." });
  if (d.dueDate && d.dueDate < d.expenseDate) ctx.addIssue({ code: "custom", message: "La scadenza non può precedere la data del documento." });
  const keys = d.items.map((x) => `${x.productId}:${x.variantId || 0}`);
  if (new Set(keys).size !== keys.length) ctx.addIssue({ code: "custom", message: "Unisci le righe duplicate dello stesso prodotto o variante." });
});

r.post("/purchases", h(async (req, res) => {
  const d = purchaseSchema.parse(req.body);
  const payloadHash = requestHash(d);
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${d.requestKey}))`);
    const [existing] = await tx.select().from(expenses).where(eq(expenses.requestKey, d.requestKey));
    if (existing) {
      if (existing.payloadHash !== payloadHash) throw new HttpError(409, "Chiave di acquisto già usata con dati diversi.");
      return { expense: existing, idempotent: true };
    }
    const [supplier] = await tx.select().from(suppliers).where(and(eq(suppliers.id, d.supplierId), eq(suppliers.active, true)));
    if (!supplier) throw new HttpError(400, "Seleziona un fornitore attivo.");
    const lines: Array<{ item: any; product: any; variant: any; total: number; name: string }> = [];
    let lineTotal = 0;
    for (const item of d.items) {
      const [product] = await tx.select().from(products).where(eq(products.id, item.productId)).for("update");
      if (!product || !product.active) throw new HttpError(404, "Un prodotto selezionato non è attivo o non esiste.");
      let variant: any = null;
      if (item.variantId) {
        [variant] = await tx.select().from(productVariants).where(and(eq(productVariants.id, item.variantId), eq(productVariants.productId, product.id))).for("update");
        if (!variant || !variant.active) throw new HttpError(400, `La variante di ${product.name} non è valida.`);
      }
      const total = item.quantity * item.unitCostCents;
      lineTotal += total;
      lines.push({ item, product, variant, total, name: variant ? `${product.name} – ${variant.name}` : product.name });
    }
    const amountCents = lineTotal + d.freightCents;
    if (amountCents <= 0) throw new HttpError(400, "Il totale acquisto deve essere maggiore di zero.");
    const [expense] = await tx.insert(expenses).values({
      description: d.description, category: "Acquisto merce", amountCents, expenseDate: d.expenseDate,
      dueDate: d.dueDate || null, status: d.status, paidAt: d.status === "pagata" ? d.paidAt || d.expenseDate : null,
      paymentMethod: d.status === "pagata" ? d.paymentMethod : null, documentNumber: d.documentNumber || null,
      supplierId: d.supplierId, sourceType: "acquisto", notes: d.notes || null,
      requestKey: d.requestKey, payloadHash, createdBy: req.user!.id,
    }).returning();
    for (const line of lines) {
      const { item, product, variant, total, name } = line;
      if (variant) {
        await tx.update(productVariants).set({
          stock: sql`${productVariants.stock} + ${item.quantity}`, costCents: item.unitCostCents,
        }).where(eq(productVariants.id, variant.id));
      } else {
        await tx.update(products).set({
          stock: sql`${products.stock} + ${item.quantity}`, costCents: item.unitCostCents, updatedAt: new Date(),
        }).where(eq(products.id, product.id));
      }
      await tx.insert(stockMovements).values({
        productId: product.id, variantId: variant?.id ?? null, qty: item.quantity, kind: "carico",
        reference: `acquisto:${expense.id}`, note: d.documentNumber ? `Documento ${d.documentNumber}` : d.description,
        createdBy: req.user!.id,
      });
      await tx.insert(expenseItems).values({
        expenseId: expense.id, productId: product.id, variantId: variant?.id ?? null,
        productNameSnapshot: name, quantity: item.quantity, unitCostCents: item.unitCostCents, lineTotalCents: total,
      });
    }
    await audit(req, "create", "supplier_purchase", expense.id, { supplierId: d.supplierId, amountCents, itemCount: lines.length }, tx);
    return { expense, idempotent: false };
  });
  res.status(result.idempotent ? 200 : 201).json({ ...result, expense: safeExpense(result.expense) });
}));

r.patch("/expenses/:id", h(async (req, res) => {
  const expenseId = id(req.params.id);
  const patch = z.object({
    status: z.enum(["da_pagare", "pagata", "annullata"]).optional(),
    dueDate: zDay.nullable().optional(), paidAt: zDay.nullable().optional(),
    paymentMethod: z.enum(["contanti", "pos", "bonifico", "bonifico_istantaneo", "satispay", "online", "altro"]).nullable().optional(),
    notes: zOptStr(4000),
  }).parse(req.body);
  const updated = await db.transaction(async (tx) => {
    const [before] = await tx.select().from(expenses).where(eq(expenses.id, expenseId)).for("update");
    if (!before) throw new HttpError(404, "Spesa non trovata.");
    if (before.status === "pagata" && patch.status && patch.status !== "pagata") throw new HttpError(409, "Una spesa già pagata non si annulla qui: registra una rettifica documentata.");
    if (before.status === "annullata" && patch.status && patch.status !== "annullata") throw new HttpError(409, "Una spesa annullata non può essere riattivata.");
    if (patch.status === "pagata" && !(patch.paidAt || before.paidAt) ) throw new HttpError(400, "Indica la data effettiva di pagamento.");
    if (patch.status === "pagata" && !(patch.paymentMethod || before.paymentMethod)) throw new HttpError(400, "Indica il metodo di pagamento.");
    if (patch.status === "annullata" && before.sourceType === "acquisto") {
      if (before.status === "pagata") throw new HttpError(409, "Acquisto già pagato: registra una rettifica documentata, non annullare l'incasso.");
      const lines = await tx.select().from(expenseItems).where(eq(expenseItems.expenseId, before.id));
      for (const line of lines) {
        if (line.variantId) {
          const [variant] = await tx.select().from(productVariants).where(eq(productVariants.id, line.variantId)).for("update");
          if (!variant || variant.stock < line.quantity) throw new HttpError(409, `Giacenza insufficiente per annullare ${line.productNameSnapshot}. Registra prima una rettifica fisica.`);
          await tx.update(productVariants).set({ stock: sql`${productVariants.stock} - ${line.quantity}` }).where(eq(productVariants.id, variant.id));
        } else {
          const [product] = await tx.select().from(products).where(eq(products.id, line.productId)).for("update");
          if (!product || product.stock < line.quantity) throw new HttpError(409, `Giacenza insufficiente per annullare ${line.productNameSnapshot}. Registra prima una rettifica fisica.`);
          await tx.update(products).set({ stock: sql`${products.stock} - ${line.quantity}`, updatedAt: new Date() }).where(eq(products.id, product.id));
        }
        await tx.insert(stockMovements).values({
          productId: line.productId, variantId: line.variantId, qty: -line.quantity, kind: "rettifica",
          reference: `annullo-acquisto:${before.id}`, note: "Storno carico per annullamento acquisto non pagato", createdBy: req.user!.id,
        });
      }
    }
    const values: any = { ...patch, updatedAt: new Date() };
    if (patch.status === "pagata") {
      values.paidAt = patch.paidAt || before.paidAt || before.expenseDate;
      values.paymentMethod = patch.paymentMethod || before.paymentMethod;
    }
    const [row] = await tx.update(expenses).set(values).where(eq(expenses.id, before.id)).returning();
    await audit(req, "update", "expense", before.id, { before: { status: before.status }, after: patch }, tx);
    return row;
  });
  res.json(safeExpense(updated));
}));

r.get("/operator-cost-profiles", h(async (_req, res) => {
  const [ops, profiles, serviceList] = await Promise.all([
    db.select({ id: operators.id, name: operators.name, active: operators.active }).from(operators).orderBy(asc(operators.sortOrder), asc(operators.name)),
    db.select().from(operatorCostProfiles),
    db.select({ id: services.id, name: services.name, active: services.active }).from(services).orderBy(asc(services.sortOrder), asc(services.name)),
  ]);
  res.json({ operators: ops.map((op) => ({
    ...op,
    profile: profiles.find((profile) => profile.operatorId === op.id) || {
      mode: "non_configurato", fixedAmountCents: null, hourlyRateCents: null,
      percentageBasisPoints: null, extraCents: null, serviceRates: {}, calculationEnabled: false, note: "",
    },
  })), services: serviceList });
}));

r.put("/operator-cost-profiles/:operatorId", h(async (req, res) => {
  const operatorId = id(req.params.operatorId);
  const d = z.object({
    mode: z.enum(["non_configurato", "fisso", "orario", "per_servizio", "percentuale"]),
    fixedAmountCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
    hourlyRateCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
    percentageBasisPoints: z.number().int().min(0).max(10000).nullable().optional(),
    extraCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
    serviceRates: z.record(z.string().regex(/^\d+$/), z.number().int().min(0).max(100_000_000)).default({}),
    note: zOptStr(2000),
  }).parse(req.body);
  if (d.mode === "fisso" && d.fixedAmountCents == null) throw new HttpError(400, "Inserisci il valore mensile concordato.");
  if (d.mode === "orario" && d.hourlyRateCents == null) throw new HttpError(400, "Inserisci la tariffa oraria concordata.");
  if (d.mode === "percentuale" && d.percentageBasisPoints == null) throw new HttpError(400, "Inserisci la percentuale concordata.");
  if (d.mode === "per_servizio" && !Object.keys(d.serviceRates).length) throw new HttpError(400, "Inserisci almeno una tariffa per servizio.");
  const [operator] = await db.select({ id: operators.id }).from(operators).where(eq(operators.id, operatorId));
  if (!operator) throw new HttpError(404, "Operatore non trovato.");
  const serviceIds = Object.keys(d.serviceRates).map(Number);
  if (serviceIds.length) {
    const found = await db.select({ id: services.id }).from(services).where(inArray(services.id, serviceIds));
    if (found.length !== serviceIds.length) throw new HttpError(400, "Una tariffa richiama un servizio inesistente.");
  }
  const values = {
    operatorId, mode: d.mode, fixedAmountCents: d.mode === "fisso" ? d.fixedAmountCents : null,
    hourlyRateCents: d.mode === "orario" ? d.hourlyRateCents : null,
    percentageBasisPoints: d.mode === "percentuale" ? d.percentageBasisPoints : null,
    extraCents: d.extraCents ?? null,
    serviceRates: d.mode === "per_servizio" ? d.serviceRates : {},
    calculationEnabled: false, note: d.note || null, updatedBy: req.user!.id, updatedAt: new Date(),
  };
  const [profile] = await db.insert(operatorCostProfiles).values(values)
    .onConflictDoUpdate({ target: operatorCostProfiles.operatorId, set: values }).returning();
  await audit(req, "upsert", "operator_cost_profile", operatorId, { ...values, calculationEnabled: false });
  res.json(profile);
}));

export default r;
