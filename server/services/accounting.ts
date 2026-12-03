import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../db";
import { payments } from "../../shared/schema";
import { addDays, romeToDate, todayRome } from "../time";

export type CashReference = "appointmentId" | "orderId" | "boardingId";
type Executor = typeof db | any;

/** The single signed-payment rule used by all management views. */
export const signedPaymentSql = sql`case when ${payments.kind} = 'rimborso' then -${payments.amountCents} else ${payments.amountCents} end`;

export async function paidAmountFor(reference: CashReference, id: number, tx: Executor = db): Promise<number> {
  const [row] = await tx.select({ cents: sql<number>`coalesce(sum(${signedPaymentSql}), 0)::int` })
    .from(payments)
    .where(and(eq(payments[reference] as any, id), eq(payments.status, "pagato")));
  return Number(row?.cents || 0);
}

export async function paidAmountsFor(reference: CashReference, ids: number[], tx: Executor = db): Promise<Map<number, number>> {
  const result = new Map<number, number>();
  if (!ids.length) return result;
  const rows = await tx.select({
    id: payments[reference] as any,
    cents: sql<number>`coalesce(sum(${signedPaymentSql}), 0)::int`,
  }).from(payments)
    .where(and(inArray(payments[reference] as any, ids), eq(payments.status, "pagato")))
    .groupBy(payments[reference] as any);
  for (const row of rows) result.set(Number(row.id), Number(row.cents));
  return result;
}

export type FinanceFilter = {
  from: string;
  to: string;
  method?: string;
  serviceId?: number;
  operatorId?: number;
  category?: string;
  search?: string;
  paymentIds?: number[];
  selfserviceIds?: number[];
  channel?: "toelettatura" | "selfservice" | "shop" | "shop_online" | "shop_negozio" | "pensione" | "altro";
};

type LedgerLine = {
  date: string;
  method: string;
  cents: number;
  source: "payment" | "selfservice";
  category: string;
  kind?: string;
  serviceId?: number | null;
  serviceName?: string | null;
  operatorId?: number | null;
  operatorName?: string | null;
  channel?: string | null;
  appointmentId?: number | null;
};

function romeDay(value: Date | string) {
  const date = value instanceof Date ? value : new Date(value);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

function allocateCents(cents: number, rows: { base: number; key: string }[]) {
  if (rows.length <= 1) return rows.map(() => cents);
  const total = rows.reduce((sum, row) => sum + Math.max(0, row.base), 0);
  if (!total) return rows.map((_, index) => index === 0 ? cents : 0);
  let allocated = 0;
  return rows.map((row, index) => {
    const part = index === rows.length - 1
      ? cents - allocated
      : Math.trunc(cents * Math.max(0, row.base) / total);
    allocated += part;
    return part;
  });
}

function searchPattern(value: string) {
  return `%${value.replace(/[\\%_]/g, "\\$&")}%`;
}

/** Reconciled, Europe/Rome cash ledger for Dashboard, Payments and Statistics. */
export async function getFinancialSummary(filter: FinanceFilter) {
  const from = romeToDate(filter.from, "00:00");
  const to = romeToDate(addDays(filter.to, 1), "00:00");
  const search = filter.search?.trim();
  const pattern = search ? searchPattern(search) : undefined;
  const paymentRowsPromise = db.execute(sql`
    with eligible_payments as (
      select p.id, p.kind, p.method, p.amount_cents, p.paid_at, p.created_at,
        p.appointment_id, p.order_id, p.boarding_id, o.channel as order_channel,
        a.operator_id, op.name as operator_name,
        a.service_id as appointment_service_id
      from payments p
      left join orders o on o.id = p.order_id
      left join appointments a on a.id = p.appointment_id
      left join operators op on op.id = a.operator_id
      left join users u on u.id = p.customer_id
      where p.status = 'pagato'
        and coalesce(p.paid_at, p.created_at) >= ${from}
        and coalesce(p.paid_at, p.created_at) < ${to}
        ${filter.paymentIds ? filter.paymentIds.length ? sql`and p.id in (${sql.join(filter.paymentIds.map((id) => sql`${id}`), sql`, `)})` : sql`and false` : sql``}
        ${filter.method ? sql`and p.method = ${filter.method}` : sql``}
        ${filter.channel === "toelettatura" ? sql`and p.appointment_id is not null` : sql``}
        ${filter.channel === "shop" ? sql`and p.order_id is not null` : sql``}
        ${filter.channel === "shop_online" ? sql`and o.channel = 'online'` : sql``}
        ${filter.channel === "shop_negozio" ? sql`and o.channel = 'negozio'` : sql``}
        ${filter.channel === "pensione" ? sql`and p.boarding_id is not null` : sql``}
        ${filter.channel === "altro" ? sql`and p.appointment_id is null and p.order_id is null and p.boarding_id is null` : sql``}
        ${filter.channel === "selfservice" ? sql`and false` : sql``}
        ${pattern ? sql`and (
          p.reason ilike ${pattern} escape '\\' or p.note ilike ${pattern} escape '\\'
          or p.id::text ilike ${pattern} escape '\\'
          or concat_ws(' ', u.first_name, u.last_name) ilike ${pattern} escape '\\'
          or exists (select 1 from appointments ax join dogs dx on dx.id = ax.dog_id where ax.id = p.appointment_id and dx.name ilike ${pattern} escape '\\')
          or exists (select 1 from boarding_requests bx join dogs dbx on dbx.id = bx.dog_id where bx.id = p.boarding_id and dbx.name ilike ${pattern} escape '\\')
          or exists (select 1 from appointments ax join operators ox on ox.id = ax.operator_id where ax.id = p.appointment_id and ox.name ilike ${pattern} escape '\\')
          or exists (select 1 from appointments ax join services sx on sx.id = ax.service_id where ax.id = p.appointment_id and sx.name ilike ${pattern} escape '\\')
          or exists (select 1 from order_items ix where ix.order_id = p.order_id and (ix.name ilike ${pattern} escape '\\' or ix.category ilike ${pattern} escape '\\'))
          or (p.order_id is null and p.boarding_id is null and p.appointment_id is null and 'Pagamento' ilike ${pattern} escape '\\')
          or (p.boarding_id is not null and 'Pensione casalinga' ilike ${pattern} escape '\\')
        )` : sql``}
    ),
    eligible_orders as (
      select distinct order_id from eligible_payments where order_id is not null
    ),
    order_bases as (
      select oi.order_id,
        coalesce(nullif(trim(oi.category), ''), case when oi.item_type = 'service' then 'Toelettatura servita' else 'Shop' end) as category,
        oi.service_id,
        sum(greatest(0, oi.qty * oi.unit_price_cents - oi.line_discount_cents))::int as base_cents
      from order_items oi
      join eligible_orders eo on eo.order_id = oi.order_id
      group by oi.order_id, coalesce(nullif(trim(oi.category), ''), case when oi.item_type = 'service' then 'Toelettatura servita' else 'Shop' end), oi.service_id
    )
    select p.id, p.kind, p.method, p.amount_cents,
      coalesce(p.paid_at, p.created_at) as booked_at,
      p.appointment_id, p.order_id, p.boarding_id, p.order_channel,
      p.operator_id, p.operator_name,
      coalesce(ob.service_id, p.appointment_service_id) as service_id,
      s.name as service_name,
      ob.category as order_category,
      coalesce(ob.base_cents, 0)::int as category_base_cents,
      coalesce(sum(ob.base_cents) over (partition by p.id), 0)::int as total_order_base_cents
    from eligible_payments p
    left join order_bases ob on ob.order_id = p.order_id
    left join services s on s.id = coalesce(ob.service_id, p.appointment_service_id)
    order by p.id, ob.category, ob.service_id
  `);

  const selfserviceRowsPromise = filter.channel && filter.channel !== "selfservice"
    ? Promise.resolve([] as any[])
    : db.execute(sql`
        select income_date::text as day, method, sum(amount_cents)::int as cents, count(*)::int as n
        from selfservice_incomes
        where income_date between ${filter.from} and ${filter.to}
          ${filter.method ? sql`and method = ${filter.method}` : sql``}
          ${filter.selfserviceIds ? filter.selfserviceIds.length ? sql`and id in (${sql.join(filter.selfserviceIds.map((id) => sql`${id}`), sql`, `)})` : sql`and false` : sql``}
          ${search ? sql`and (station ilike ${pattern!} escape '\\' or coalesce(category, '') ilike ${pattern!} escape '\\' or coalesce(note, '') ilike ${pattern!} escape '\\' or id::text ilike ${pattern!} escape '\\' or ('selfservice-' || id::text) ilike ${pattern!} escape '\\')` : sql``}
        group by income_date, method order by income_date, method
      `).then((result) => result.rows as any[]);
  const shouldCountSelfservice = !((filter.channel && filter.channel !== "selfservice") || filter.serviceId || filter.operatorId || (filter.category && filter.category !== "Self-service"));
  const selfserviceCountPromise = shouldCountSelfservice ? db.execute(sql`
    select count(*)::int as n from selfservice_incomes where income_date between ${filter.from} and ${filter.to}
    ${filter.method ? sql`and method = ${filter.method}` : sql``}
    ${filter.selfserviceIds ? filter.selfserviceIds.length ? sql`and id in (${sql.join(filter.selfserviceIds.map((id) => sql`${id}`), sql`, `)})` : sql`and false` : sql``}
    ${search ? sql`and (station ilike ${pattern!} escape '\\' or coalesce(category, '') ilike ${pattern!} escape '\\' or coalesce(note, '') ilike ${pattern!} escape '\\' or id::text ilike ${pattern!} escape '\\' or ('selfservice-' || id::text) ilike ${pattern!} escape '\\')` : sql``}
  `).then((result) => result.rows as any[]) : Promise.resolve([] as any[]);
  const [paymentRows, selfserviceRows, ssCountRows] = await Promise.all([paymentRowsPromise, selfserviceRowsPromise, selfserviceCountPromise]);
  const paymentLines: LedgerLine[] = [];
  const grouped = new Map<number, any[]>();
  for (const row of paymentRows.rows as any[]) {
    const id = Number(row.id);
    const list = grouped.get(id) || [];
    list.push(row);
    grouped.set(id, list);
  }
  for (const list of grouped.values()) {
    const first = list[0];
    const sign = first.kind === "rimborso" ? -1 : 1;
    const cents = sign * Number(first.amount_cents);
    const hasOrderLines = first.order_id != null && list.some((row) => row.order_category);
    const portions = hasOrderLines
      ? list.filter((row) => row.order_category).map((row) => ({ row, base: Number(row.category_base_cents), key: `${row.order_category}:${row.service_id || 0}` }))
      : [];
    const allocated = portions.length
      ? allocateCents(cents, portions.map(({ base, key }) => ({ base, key })))
      : [cents];
    const sourceRows = portions.length ? portions : [{ row: first, base: 0, key: "direct" }];
    sourceRows.forEach(({ row }, index) => {
      const category = row.order_category || (row.order_id ? "Shop" : row.appointment_id ? "Toelettatura servita" : row.boarding_id ? "Pensione" : "Altro");
      paymentLines.push({
        date: romeDay(row.booked_at),
        method: row.method,
        cents: allocated[index],
        source: "payment",
        category,
        kind: row.kind,
        serviceId: row.service_id == null ? null : Number(row.service_id),
        serviceName: row.service_name,
        operatorId: row.operator_id == null ? null : Number(row.operator_id),
        operatorName: row.operator_name,
        channel: row.order_channel,
        appointmentId: row.appointment_id == null ? null : Number(row.appointment_id),
      });
    });
  }

  const ledger: LedgerLine[] = [...paymentLines];
  for (const row of selfserviceRows) {
    ledger.push({ date: String(row.day).slice(0, 10), method: row.method, cents: Number(row.cents), source: "selfservice", category: "Self-service" });
  }

  const filteredLedger = ledger.filter((row) =>
    (!filter.serviceId || row.serviceId === filter.serviceId) &&
    (!filter.operatorId || row.operatorId === filter.operatorId) &&
    (!filter.category || row.category === filter.category),
  );
  const totalReceivedCents = filteredLedger.reduce((sum, row) => sum + row.cents, 0);
  const selfserviceRegisterCents = filteredLedger.filter((row) => row.source === "selfservice").reduce((sum, row) => sum + row.cents, 0);
  const selfserviceCents = filteredLedger.filter((row) => row.category === "Self-service").reduce((sum, row) => sum + row.cents, 0);
  const revenueByCategory = new Map<string, number>();
  const byMethodMap = new Map<string, number>();
  const dailyMap = new Map<string, number>();
  const monthlyMap = new Map<string, number>();
  const selfserviceMonthlyMap = new Map<string, number>();
  const serviceMap = new Map<string, { id: number; name: string; revenue: number }>();
  const operatorMap = new Map<string, { id: number; name: string; revenue: number }>();
  for (const row of filteredLedger) {
    revenueByCategory.set(row.category, (revenueByCategory.get(row.category) || 0) + row.cents);
    byMethodMap.set(row.method, (byMethodMap.get(row.method) || 0) + row.cents);
    dailyMap.set(row.date, (dailyMap.get(row.date) || 0) + row.cents);
    const month = row.date.slice(0, 7);
    monthlyMap.set(month, (monthlyMap.get(month) || 0) + row.cents);
    if (row.source === "selfservice") selfserviceMonthlyMap.set(month, (selfserviceMonthlyMap.get(month) || 0) + row.cents);
    if (row.source === "payment" && row.serviceId && row.serviceName) {
      const key = String(row.serviceId);
      const current = serviceMap.get(key) || { id: row.serviceId, name: row.serviceName, revenue: 0 };
      current.revenue += row.cents;
      serviceMap.set(key, current);
    }
    if (row.source === "payment" && row.operatorId && row.operatorName) {
      const key = String(row.operatorId);
      const current = operatorMap.get(key) || { id: row.operatorId, name: row.operatorName, revenue: 0 };
      current.revenue += row.cents;
      operatorMap.set(key, current);
    }
  }

  const categoryAmount = (name: string) => revenueByCategory.get(name) || 0;
  const depositsCents = filteredLedger.filter((row) => row.source === "payment" && row.kind === "acconto").reduce((sum, row) => sum + row.cents, 0);
  const refundsCents = -filteredLedger.filter((row) => row.source === "payment" && row.kind === "rimborso").reduce((sum, row) => sum + row.cents, 0);
  return {
    totalReceivedCents,
    grossPaymentsCents: totalReceivedCents - selfserviceCents,
    selfserviceCents,
    selfserviceRegisterCents,
    selfserviceCount: Number(ssCountRows[0]?.n || 0),
    depositsCents,
    refundsCents,
    revenue: {
      grooming: categoryAmount("Toelettatura servita"),
      shop: categoryAmount("Shop"),
      boarding: categoryAmount("Pensione"),
      other: [...revenueByCategory.entries()].filter(([name]) => !["Toelettatura servita", "Self-service", "Pensione", "Shop"].includes(name)).reduce((sum, [, cents]) => sum + cents, 0),
      deposits: depositsCents,
      refunds: refundsCents,
    },
    byCategory: [...revenueByCategory].map(([category, cents]) => ({ category, cents })),
    methods: [...byMethodMap].map(([method, cents]) => ({ method, cents })),
    daily: [...dailyMap].map(([day, cents]) => ({ day, cents })).sort((a, b) => a.day.localeCompare(b.day)),
    monthly: [...monthlyMap].map(([month, payments]) => ({ month, payments })).sort((a, b) => a.month.localeCompare(b.month)),
    selfserviceMonthly: [...selfserviceMonthlyMap].map(([month, cents]) => ({ month, cents })).sort((a, b) => a.month.localeCompare(b.month)),
    byService: [...serviceMap.values()].map((row) => ({ name: row.name, serviceId: row.id, revenue: row.revenue })).sort((a, b) => b.revenue - a.revenue),
    byOperator: [...operatorMap.values()].map((row) => ({ name: row.name, id: row.id, revenue: row.revenue })).sort((a, b) => b.revenue - a.revenue),
  };
}

export function rollingFinanceRange() {
  const to = todayRome();
  return { from: addDays(to, -365), to };
}

/** Receivables are a current balance, never cash received in the selected period. */
export async function getOutstanding() {
  const [apps, ords, boarding] = await Promise.all([
    db.execute(sql`select a.id, a.customer_id, a.start_at, a.status, coalesce(a.final_price_cents, a.estimated_price_cents) as price,
      coalesce((select sum(case when p.kind='rimborso' then -p.amount_cents else p.amount_cents end) from payments p where p.appointment_id = a.id and p.status='pagato'),0)::int as paid,
      u.first_name || ' ' || u.last_name as customer, d.name as dog, s.name as service
      from appointments a join users u on u.id=a.customer_id join dogs d on d.id=a.dog_id join services s on s.id=a.service_id
      where a.status in ('completata','confermata','attesa_pagamento') and coalesce(a.final_price_cents,a.estimated_price_cents) is not null
      order by a.start_at desc`),
    db.execute(sql`select o.id, o.customer_id, o.created_at, o.status, o.total_cents as price,
      coalesce((select sum(case when p.kind='rimborso' then -p.amount_cents else p.amount_cents end) from payments p where p.order_id=o.id and p.status='pagato'),0)::int as paid,
      coalesce(u.first_name || ' ' || u.last_name,'Banco') as customer
      from orders o left join users u on u.id=o.customer_id where o.status <> 'annullato' order by o.created_at desc`),
    db.execute(sql`select b.id, b.customer_id, b.start_date, b.end_date, b.status, b.price_cents as price,
      coalesce((select sum(case when p.kind='rimborso' then -p.amount_cents else p.amount_cents end) from payments p where p.boarding_id=b.id and p.status='pagato'),0)::int as paid,
      u.first_name || ' ' || u.last_name as customer, d.name as dog
      from boarding_requests b join users u on u.id=b.customer_id join dogs d on d.id=b.dog_id
      where b.status in ('confermata','in_corso','completata') and b.price_cents is not null order by b.start_date desc`),
  ]);
  const unpaid = (result: any) => result.rows.filter((row: any) => Number(row.price) > Number(row.paid));
  const appointments = unpaid(apps), orders = unpaid(ords), stays = unpaid(boarding);
  return { appointments, orders, boarding: stays,
    totalCents: [...appointments, ...orders, ...stays].reduce((sum, row) => sum + Number(row.price) - Number(row.paid), 0) };
}
