import { Router } from "express";
import { z } from "zod";
import { and, asc, desc, eq, gte, sql, lte, inArray, or, ilike, ne } from "drizzle-orm";
import { db } from "../../db";
import { products, productVariants, productCategories, suppliers, stockMovements, orders, orderItems, users, boardingRequests, boardingEvents, dogs, payments, services } from "../../../shared/schema";
import { requirePerm, requireAdmin } from "../../auth";
import { crud } from "../../crud";
import { audit } from "../../services/audit";
import { notifyUser } from "../../services/notify";
import { priceItems, promoDiscount, setOrderStatus, commitStock } from "../../services/shop";
import { awardForAmount, ensureCard, redeem } from "../../services/loyalty";
import { getSettings } from "../../services/settings";
import { boardingFitsCapacity, boardingSettlement } from "../../../shared/boarding-settlement";
import { sendXlsx, sendPdf } from "../../services/exporter";
import { h, HttpError, id, slugify, zOptStr, zDay, zTime, toCsv } from "../../util";
import { addDays, dateToRome, romeToDate } from "../../time";
import { ORDER_STATUS, BOARDING_STATUS } from "../../../shared/constants";
import { paidAmountsFor } from "../../services/accounting";

const r = Router();

function boardingInterval(startDate: string, endDate: string, plannedCheckInAt?: Date | null, plannedCheckOutAt?: Date | null) {
  const checkInTime = plannedCheckInAt ? dateToRome(plannedCheckInAt).time : "00:00";
  const checkOutTime = plannedCheckOutAt ? dateToRome(plannedCheckOutAt).time : null;
  const startAt = romeToDate(startDate, checkInTime);
  const endAt = checkOutTime ? romeToDate(endDate, checkOutTime) : romeToDate(addDays(endDate, 1), "00:00");
  return { startAt, endAt };
}

async function assertBoardingCapacity(tx: any, candidate: { startAt: Date; endAt: Date }, capacity: number, excludeId?: number) {
  const candidateStart = dateToRome(candidate.startAt).day;
  const candidateEnd = dateToRome(candidate.endAt).day;
  const rows = await tx.select({
    id: boardingRequests.id, startDate: boardingRequests.startDate, endDate: boardingRequests.endDate,
    plannedCheckInAt: boardingRequests.plannedCheckInAt, plannedCheckOutAt: boardingRequests.plannedCheckOutAt,
  }).from(boardingRequests).where(and(
    inArray(boardingRequests.status, ["confermata", "in_corso"]),
    lte(boardingRequests.startDate, candidateEnd), gte(boardingRequests.endDate, candidateStart),
    excludeId ? ne(boardingRequests.id, excludeId) : sql`true`,
  ));
  const existing = rows.map((row: any) => boardingInterval(row.startDate, row.endDate, row.plannedCheckInAt, row.plannedCheckOutAt))
    .map((interval: any) => ({ startAt: interval.startAt.getTime(), endAt: interval.endAt.getTime() }));
  if (!boardingFitsCapacity(existing, { startAt: candidate.startAt.getTime(), endAt: candidate.endAt.getTime() }, capacity)) {
    throw new HttpError(409, "La capienza impostata è superata in una parte dell’intervallo scelto.");
  }
}

// ---------- categorie e prodotti ----------
r.use("/categories", crud({
  table: productCategories, entity: "product_category", perm: "shop", order: [{ col: "sortOrder", dir: "asc" }, { col: "name", dir: "asc" }],
  schema: z.object({ name: z.string().trim().min(1).max(80), sortOrder: z.coerce.number().int().default(0), active: z.boolean().default(true) }),
  beforeSave: (d) => (d.name ? { ...d, slug: slugify(d.name) } : d),
}));

r.use("/products", (req, res, next) => {
  if (req.user?.role === "admin") return next();
  if (["POST", "PATCH"].includes(req.method) && Object.prototype.hasOwnProperty.call(req.body || {}, "costCents")) {
    return res.status(403).json({ error: "Il costo d'acquisto è modificabile solo dall'Admin." });
  }
  const send = res.json.bind(res);
  res.json = ((payload: any) => {
    const clean = (row: any) => {
      if (!row || typeof row !== "object") return row;
      const { costCents: _privateCost, ...rest } = row;
      return rest;
    };
    if (Array.isArray(payload)) return send(payload.map(clean));
    if (payload && Array.isArray(payload.rows)) return send({ ...payload, rows: payload.rows.map(clean) });
    return send(clean(payload));
  }) as typeof res.json;
  next();
});

r.use("/products", crud({
  table: products, entity: "product", perm: "shop", search: ["name", "sku", "barcode", "category"], filters: ["category", "supplierId", "active", "isFood"],
  order: [{ col: "name", dir: "asc" }],
  schema: z.object({
    name: z.string().trim().min(1).max(160), category: z.string().trim().min(1).max(80), brand: zOptStr(120), description: zOptStr(5000),
    priceCents: z.number().int().min(0), salePriceCents: z.number().int().min(0).nullable().optional(), costCents: z.number().int().min(0).nullable().optional(),
    vatRate: z.coerce.number().min(0).max(30).default(22).transform(String), sku: zOptStr(60), barcode: zOptStr(60),
    minStock: z.number().int().min(0).default(0), supplierId: z.number().int().positive().nullable().optional(), imageUrl: zOptStr(500),
    isFood: z.boolean().default(false), privateLabel: z.boolean().default(false), earnsPoints: z.boolean().default(true),
    visibleOnline: z.boolean().default(true), active: z.boolean().default(true),
  }),
  beforeSave: async (d, ex) => {
    if (d.category) await db.insert(productCategories).values({ name: d.category, slug: slugify(d.category) }).onConflictDoNothing();
    return ex ? d : { ...d, slug: `${slugify(d.name)}-${Date.now().toString(36)}` };
  },
}));

// varianti (taglia, gusto, formato…) con giacenza propria
r.get("/products/:id/variants", requirePerm("shop", "magazzino"), h(async (req, res) => {
  const rows = await db.select().from(productVariants).where(eq(productVariants.productId, id(req.params.id))).orderBy(asc(productVariants.sortOrder), asc(productVariants.id));
  res.json(req.user!.role === "admin" ? rows : rows.map(({ costCents: _cost, ...row }) => row));
}));
const variantSchema = z.object({ name: z.string().trim().min(1).max(120), sku: zOptStr(60), priceCents: z.number().int().min(0).nullable().optional(), costCents: z.number().int().min(0).nullable().optional(), minStock: z.number().int().min(0).default(0), active: z.boolean().default(true), sortOrder: z.coerce.number().int().default(0) });
r.post("/products/:id/variants", requirePerm("shop"), h(async (req, res) => {
  if (req.user!.role !== "admin" && Object.prototype.hasOwnProperty.call(req.body || {}, "costCents")) throw new HttpError(403, "Il costo della variante è visibile e modificabile solo dall'Admin.");
  const [v] = await db.insert(productVariants).values({ ...variantSchema.parse(req.body), productId: id(req.params.id) }).returning();
  await audit(req, "create", "product_variant", v.id);
  res.status(201).json(v);
}));
r.patch("/variants/:id", requirePerm("shop"), h(async (req, res) => {
  if (req.user!.role !== "admin" && Object.prototype.hasOwnProperty.call(req.body || {}, "costCents")) throw new HttpError(403, "Il costo della variante è visibile e modificabile solo dall'Admin.");
  const [v] = await db.update(productVariants).set(variantSchema.partial().parse(req.body)).where(eq(productVariants.id, id(req.params.id))).returning();
  if (!v) throw new HttpError(404, "Variante non trovata");
  res.json(v);
}));

// ---------- magazzino ----------
r.post("/stock", requirePerm("magazzino"), h(async (req, res) => {
  const d = z.object({
    productId: z.number().int().positive(), variantId: z.number().int().positive().nullable().optional(), qty: z.number().int().refine((n) => n !== 0),
    kind: z.enum(["carico", "scarico", "reso", "rettifica", "inventario"]), reference: zOptStr(120), note: zOptStr(1000),
  }).parse(req.body);
  const p = await db.transaction(async (tx) => {
    const target = d.variantId ? productVariants : products;
    const [cur] = d.variantId ? await tx.select().from(productVariants).where(and(eq(productVariants.id, d.variantId), eq(productVariants.productId, d.productId))).for("update")
      : await tx.select().from(products).where(eq(products.id, d.productId)).for("update");
    if (!cur) throw new HttpError(404, "Prodotto o variante non trovati");
    // "inventario" = conteggio fisico: qty è la giacenza reale, il movimento registra la differenza
    const qty = d.kind === "inventario" ? d.qty - cur.stock : d.kind === "scarico" ? -Math.abs(d.qty) : d.kind === "carico" || d.kind === "reso" ? Math.abs(d.qty) : d.qty;
    if (cur.stock + qty < 0) throw new HttpError(400, "La giacenza non può diventare negativa");
    const [row] = await tx.update(target as any).set({ stock: sql`stock + ${qty}` }).where(eq((target as any).id, cur.id)).returning();
    await tx.insert(stockMovements).values({ productId: d.productId, variantId: d.variantId ?? null, qty, kind: d.kind, reference: d.reference, note: d.note, createdBy: req.user!.id });
    return row;
  });
  await audit(req, "stock_" + d.kind, "product", d.productId, d);
  res.json(p);
}));

r.get("/stock/movements", requirePerm("magazzino"), h(async (req, res) => {
  const pid = req.query.productId ? id(req.query.productId) : null;
  res.json(await db.select({ m: stockMovements, product: products.name, variant: productVariants.name }).from(stockMovements).innerJoin(products, eq(products.id, stockMovements.productId))
    .leftJoin(productVariants, eq(productVariants.id, stockMovements.variantId))
    .where(pid ? eq(stockMovements.productId, pid) : undefined).orderBy(desc(stockMovements.createdAt)).limit(300)
    .then((rows) => rows.map((x) => ({ ...x.m, product: x.variant ? `${x.product} – ${x.variant}` : x.product }))));
}));

r.get("/stock/low", requirePerm("magazzino", "shop"), h(async (_req, res) => {
  const [prods, vars] = await Promise.all([
    db.select().from(products).where(and(eq(products.active, true), lte(products.stock, products.minStock))).orderBy(asc(products.stock)),
    db.select({ v: productVariants, product: products.name }).from(productVariants).innerJoin(products, eq(products.id, productVariants.productId))
      .where(and(eq(productVariants.active, true), lte(productVariants.stock, productVariants.minStock))),
  ]);
  // i prodotti con varianti si valutano sulle varianti
  const withVariants = new Set(vars.map((x) => x.v.productId));
  res.json([...prods.filter((p) => !withVariants.has(p.id)).map((p) => ({ id: p.id, name: p.name, stock: p.stock, minStock: p.minStock })),
    ...vars.map((x) => ({ id: x.v.productId, variantId: x.v.id, name: `${x.product} – ${x.v.name}`, stock: x.v.stock, minStock: x.v.minStock }))]);
}));

/** Inventario completo (CSV, Excel o PDF). */
r.get("/stock/inventory", requireAdmin, h(async (req, res) => {
  const rows = (await db.execute(sql`select p.name as prodotto, coalesce(v.name, '') as variante, coalesce(v.sku, p.sku) as sku, p.category as categoria,
      coalesce(v.stock, p.stock) as giacenza, coalesce(v.min_stock, p.min_stock) as scorta_minima, coalesce(v.price_cents, p.sale_price_cents, p.price_cents) as prezzo,
      p.cost_cents as costo, coalesce(v.stock, p.stock) * coalesce(p.cost_cents, 0) as valore
    from products p left join product_variants v on v.product_id = p.id and v.active where p.active order by p.category, p.name, v.sort_order`)).rows as any[];
  const fmt = String(req.query.format || "csv");
  const sheet = { name: "Inventario", columns: [{ key: "prodotto", label: "Prodotto", width: 20 }, { key: "variante", label: "Variante", width: 12 }, { key: "sku", label: "SKU", width: 10 }, { key: "categoria", label: "Categoria", width: 12 },
    { key: "giacenza", label: "Giacenza", width: 8 }, { key: "scorta_minima", label: "Scorta min.", width: 8 }, { key: "prezzo", label: "Prezzo", money: true, width: 9 }, { key: "costo", label: "Costo", money: true, width: 9 }, { key: "valore", label: "Valore a costo", money: true, width: 11 }],
    rows, totals: { prodotto: "Totale", giacenza: rows.reduce((a, r) => a + Number(r.giacenza), 0), valore: rows.reduce((a, r) => a + Number(r.valore), 0) } } as any;
  if (fmt === "xlsx") return sendXlsx(res, "inventario", [sheet]);
  if (fmt === "pdf") return sendPdf(res, "inventario", "Inventario magazzino", new Date().toLocaleDateString("it-IT"), [sheet]);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="inventario.csv"');
  res.send(toCsv(rows.map((x) => ({ ...x, prezzo: (Number(x.prezzo) / 100).toFixed(2), costo: x.costo == null ? "" : (Number(x.costo) / 100).toFixed(2), valore: (Number(x.valore) / 100).toFixed(2) }))));
}));
r.get("/stock/export.csv", requirePerm("magazzino"), (req, res) => res.redirect("/api/admin/stock/inventory?format=csv"));

r.use("/suppliers", crud({
  table: suppliers, entity: "supplier", perm: "magazzino", search: ["name", "contact", "email"], order: [{ col: "name", dir: "asc" }],
  schema: z.object({
    name: z.string().trim().min(1).max(160), category: zOptStr(80), contact: zOptStr(120), email: zOptStr(255), phone: zOptStr(40),
    vatNumber: zOptStr(20), address: zOptStr(255), notes: zOptStr(4000), active: z.boolean().default(true),
  }),
}));

// ---------- ordini ----------
r.get("/orders", requirePerm("shop"), h(async (req, res) => {
  const status = req.query.status ? String(req.query.status) : null;
  const channel = req.query.channel ? String(req.query.channel) : null;
  const os = await db.select({ o: orders, customer: sql<string>`coalesce(${users.firstName} || ' ' || ${users.lastName}, 'Cliente al banco')`, email: users.email, phone: users.phone })
    .from(orders).leftJoin(users, eq(users.id, orders.customerId)).where(and(status ? eq(orders.status, status) : undefined, channel ? eq(orders.channel, channel) : undefined))
    .orderBy(desc(orders.createdAt)).limit(300);
  const ids = os.map((x) => x.o.id);
  const [items, paid] = ids.length ? await Promise.all([
    db.select().from(orderItems).where(inArray(orderItems.orderId, ids)),
    paidAmountsFor("orderId", ids),
  ]) : [[], new Map<number, number>()];
  res.json(os.map((x) => ({
    ...x.o, customer: x.customer, email: x.email, phone: x.phone, items: items.filter((i) => i.orderId === x.o.id),
    paidCents: paid.get(x.o.id) || 0,
  })));
}));

r.patch("/orders/:id", requirePerm("shop"), h(async (req, res) => {
  const oid = id(req.params.id);
  const d = z.object({ status: z.enum(Object.keys(ORDER_STATUS) as [string, ...string[]]), notes: zOptStr(2000) }).parse(req.body);
  const o = await setOrderStatus(oid, d.status, req.user!.id, d.notes);
  await audit(req, "order_status", "order", oid, d);
  res.json(o);
}));

/** Vendita registrata in negozio: scarica il magazzino, registra l'incasso e accredita i punti al cliente (se indicato). */
r.post("/orders/counter-sale", requirePerm("shop", "pagamenti"), h(async (req, res) => {
  const d = z.object({
    customerId: z.number().int().positive().nullable().optional(),
    items: z.array(z.object({ productId: z.number().int().positive(), variantId: z.number().int().positive().nullable().optional(), qty: z.number().int().min(1).max(500) })).max(100).optional(),
    lines: z.array(z.object({
      itemType: z.enum(["product", "service"]),
      productId: z.number().int().positive().nullable().optional(),
      variantId: z.number().int().positive().nullable().optional(),
      serviceId: z.number().int().positive().nullable().optional(),
      qty: z.number().int().min(1).max(500),
      unitPriceCents: z.number().int().min(0).max(10_000_000).nullable().optional(),
      lineDiscountCents: z.number().int().min(0).max(10_000_000).default(0),
      category: z.string().trim().min(1).max(80).optional(),
    })).max(100).optional(),
    method: z.enum(["contanti", "pos", "satispay", "bonifico_istantaneo", "bonifico", "altro"]), methodLabel: zOptStr(60),
    promoCode: zOptStr(40), pointsToUse: z.number().int().min(0).default(0), notes: zOptStr(1000),
    requestKey: z.string().uuid().optional(),
  }).parse(req.body);
  if (!d.lines?.length && !d.items?.length) throw new HttpError(400, "Aggiungi almeno un prodotto o una prestazione.");
  const s = await getSettings();
  const outcome = await db.transaction(async (tx) => {
    if (d.requestKey) {
      const [prior] = await tx.select().from(orders).where(eq(orders.adminSaleKey, d.requestKey));
      if (prior) {
        if (prior.adminSaleActorId !== req.user!.id) throw new HttpError(409, "Chiave vendita già utilizzata.");
        return { order: prior, duplicate: true };
      }
    }
    const inputLines = d.lines?.length ? d.lines : d.items!.map((item) => ({ ...item, itemType: "product" as const, unitPriceCents: null, lineDiscountCents: 0, category: "Shop" }));
    const categories = new Set(s.payments.revenueCategories.map((name) => name.trim().toLocaleLowerCase("it-IT")));
    for (const line of inputLines) {
      const defaultCategory = line.itemType === "service" ? "Toelettatura servita" : "Shop";
      const category = line.category || (categories.has(defaultCategory.toLocaleLowerCase("it-IT")) ? defaultCategory : "Altro");
      if (!categories.has(category.toLocaleLowerCase("it-IT"))) throw new HttpError(400, "Categoria economica non attiva.");
      if (line.lineDiscountCents > (line.unitPriceCents ?? 10_000_000) * line.qty) throw new HttpError(400, "Lo sconto supera l'importo della riga.");
      if (line.itemType === "product" && !line.productId) throw new HttpError(400, "Seleziona un prodotto per ogni riga prodotto.");
      if (line.itemType === "service" && !line.serviceId) throw new HttpError(400, "Seleziona una prestazione per ogni riga servizio.");
    }
    const productInputs = inputLines.filter((line) => line.itemType === "product").map((line) => ({
        productId: line.productId!, variantId: line.variantId ?? null, qty: line.qty,
    }));
    const productPricing = productInputs.length
      ? await priceItems(tx, productInputs, { onlineOnly: false })
      : { lines: [], subtotal: 0, pointsBase: 0 };
    const productCatalog = productInputs.length
      ? await tx.select({ id: products.id, earnsPoints: products.earnsPoints }).from(products).where(inArray(products.id, productInputs.map((line) => line.productId)))
      : [];
    const eligibleProducts = new Set(productCatalog.filter((row) => row.earnsPoints).map((row) => row.id));
    let productIndex = 0;
    const normalizedLines: {
      productId: number | null; variantId: number | null; serviceId: number | null;
      itemType: string; category: string; name: string; qty: number; unitPriceCents: number; lineDiscountCents: number;
    }[] = [];
    for (const input of inputLines) {
      if (input.itemType === "product") {
        const priced = productPricing.lines[productIndex++];
        const unitPriceCents = input.unitPriceCents ?? priced.unitPriceCents;
        if (input.lineDiscountCents > unitPriceCents * input.qty) throw new HttpError(400, "Lo sconto supera l'importo della riga.");
        normalizedLines.push({
          ...priced, itemType: "product", serviceId: null, category: input.category || (categories.has("shop") ? "Shop" : "Altro"),
          unitPriceCents, lineDiscountCents: input.lineDiscountCents,
        });
      } else {
        const [service] = await tx.select().from(services).where(eq(services.id, input.serviceId!));
        if (!service || !service.active) throw new HttpError(400, "Prestazione non disponibile.");
        const unitPriceCents = input.unitPriceCents ?? service.priceCents;
        if (unitPriceCents == null) throw new HttpError(400, `Inserisci il prezzo per ${service.name}.`);
        if (input.lineDiscountCents > unitPriceCents * input.qty) throw new HttpError(400, "Lo sconto supera l'importo della riga.");
        normalizedLines.push({
          productId: null, variantId: null, serviceId: service.id, itemType: "service",
          category: input.category || (categories.has("toelettatura servita") ? "Toelettatura servita" : "Altro"), name: service.name,
          qty: input.qty, unitPriceCents, lineDiscountCents: input.lineDiscountCents,
        });
      }
    }
    const subtotal = normalizedLines.reduce((sum, line) => sum + line.unitPriceCents * line.qty, 0);
    const lineDiscount = normalizedLines.reduce((sum, line) => sum + line.lineDiscountCents, 0);
    const productNet = normalizedLines.filter((line) => line.itemType === "product").reduce((sum, line) => sum + line.unitPriceCents * line.qty - line.lineDiscountCents, 0);
    const serviceNet = normalizedLines.filter((line) => line.itemType === "service").reduce((sum, line) => sum + line.unitPriceCents * line.qty - line.lineDiscountCents, 0);
    if (d.promoCode && serviceNet > 0) throw new HttpError(400, "Il codice promozionale shop non si applica alle prestazioni.");
    const promo = await promoDiscount(tx, d.promoCode, Math.max(0, productNet));
    const discount = lineDiscount + promo;
    let pointsDiscount = 0;
    if (d.pointsToUse > 0) {
      if (!d.customerId) throw new HttpError(400, "Per usare i punti seleziona il cliente");
      if (!s.loyalty.pointValueCents) throw new HttpError(400, "Imposta il valore del punto in Impostazioni → Fidelity");
      pointsDiscount = Math.min(d.pointsToUse * s.loyalty.pointValueCents, Math.max(0, productNet - promo));
      if (pointsDiscount <= 0 || d.pointsToUse * s.loyalty.pointValueCents > Math.max(0, productNet - promo)) throw new HttpError(400, "I punti richiesti superano il valore dei prodotti scontabili.");
    }
    const total = subtotal - discount - pointsDiscount;
    const bankTransferPending = d.method === "bonifico" && total > 0;
    if (bankTransferPending && d.pointsToUse > 0) throw new HttpError(400, "Per usare punti Fidelity scegli un metodo già incassato; il bonifico deve ancora essere verificato.");
    const [o] = await tx.insert(orders).values({
      customerId: d.customerId ?? null, adminSaleKey: d.requestKey, adminSaleActorId: req.user!.id,
      channel: "negozio", status: bankTransferPending ? "in_attesa" : "completato", subtotalCents: subtotal, discountCents: discount, totalCents: total,
      promoCode: d.promoCode, delivery: "ritiro", notes: d.notes, pointsUsed: d.pointsToUse, pointsDiscountCents: pointsDiscount,
    }).onConflictDoNothing({ target: orders.adminSaleKey }).returning();
    if (!o) {
      const [prior] = await tx.select().from(orders).where(eq(orders.adminSaleKey, d.requestKey!));
      if (!prior || prior.adminSaleActorId !== req.user!.id) throw new HttpError(409, "La vendita è già stata registrata.");
      return { order: prior, duplicate: true };
    }
    await tx.insert(orderItems).values(normalizedLines.map((line) => ({ ...line, orderId: o.id })));
    if (!bankTransferPending) await commitStock(tx, o.id, req.user!.id, "vendita_negozio");
    if (d.pointsToUse > 0 && !bankTransferPending) {
      const card = await ensureCard(d.customerId!, tx);
      await redeem(card.id, d.pointsToUse, `Sconto punti – vendita #${o.id}`, { orderId: o.id, valueCents: pointsDiscount, createdBy: req.user!.id }, tx);
    }
    if (total > 0) await tx.insert(payments).values({
      orderId: o.id, customerId: d.customerId ?? null, kind: "totale", method: d.method, methodLabel: d.methodLabel,
      amountCents: total, status: bankTransferPending ? "in_attesa" : "pagato",
      paidAt: bankTransferPending ? null : new Date(),
      reason: `Vendita al banco #${o.id}`, createdBy: req.user!.id,
    });
    if (d.customerId && !bankTransferPending) {
      const pointsBase = normalizedLines.filter((line) => line.itemType === "product" && eligibleProducts.has(line.productId!))
        .reduce((sum, line) => sum + Math.max(0, line.unitPriceCents * line.qty - line.lineDiscountCents), 0);
      await awardForAmount(d.customerId, Math.max(0, Math.min(pointsBase, total)), `Acquisto in negozio #${o.id}`, { orderId: o.id, createdBy: req.user!.id, target: "shop" }, tx);
    }
    return { order: o, duplicate: false };
  });
  if (outcome.duplicate) return res.json(outcome.order);
  await audit(req, "counter_sale", "order", outcome.order.id, { ...d, paymentPending: d.method === "bonifico" });
  res.status(201).json({ ...outcome.order, paymentPending: d.method === "bonifico" });
}));

// ---------- pensione casalinga ----------
r.post("/boarding", requirePerm("pensione"), h(async (req, res) => {
  const d = z.object({
    customerId: z.number().int().positive(), dogId: z.number().int().positive(),
    startDate: zDay, endDate: zDay, checkInTime: zTime, checkOutTime: zTime,
    priceCents: z.number().int().min(0).max(10_000_000).nullable().optional(),
    needs: zOptStr(2000), customerNotes: zOptStr(2000), adminNotes: zOptStr(4000), feedingNotes: zOptStr(2000),
  }).parse(req.body);
  if (d.endDate < d.startDate) throw new HttpError(400, "La data di uscita deve essere uguale o successiva all’ingresso.");
  const plannedCheckInAt = romeToDate(d.startDate, d.checkInTime);
  const plannedCheckOutAt = romeToDate(d.endDate, d.checkOutTime);
  if (plannedCheckOutAt <= plannedCheckInAt) throw new HttpError(400, "L’uscita pianificata deve seguire l’ingresso.");
  const settings = await getSettings();
  const result = await db.transaction(async (tx) => {
    const [customer] = await tx.select({ id: users.id, active: users.active, role: users.role }).from(users).where(eq(users.id, d.customerId));
    const [dog] = await tx.select({ id: dogs.id, name: dogs.name }).from(dogs)
      .where(and(eq(dogs.id, d.dogId), eq(dogs.ownerId, d.customerId), eq(dogs.archived, false)));
    if (!customer || !customer.active || customer.role !== "customer" || !dog) throw new HttpError(404, "Seleziona un cliente registrato e un suo cane.");
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"boarding-capacity"}))`);
    const [duplicate] = await tx.select({ id: boardingRequests.id }).from(boardingRequests).where(and(
      eq(boardingRequests.customerId, d.customerId), eq(boardingRequests.dogId, d.dogId),
      inArray(boardingRequests.status, ["richiesta", "info_richieste", "proposta", "confermata", "in_corso"]),
      lte(boardingRequests.startDate, d.endDate), gte(boardingRequests.endDate, d.startDate),
    )).limit(1);
    if (duplicate) throw new HttpError(409, "Esiste già un soggiorno sovrapposto per questo cane.");
    if (settings.boarding.capacityDogs != null) {
      await assertBoardingCapacity(tx, { startAt: plannedCheckInAt, endAt: plannedCheckOutAt }, settings.boarding.capacityDogs);
    }
    const [boarding] = await tx.insert(boardingRequests).values({
      customerId: d.customerId, dogId: d.dogId, startDate: d.startDate, endDate: d.endDate, status: "confermata",
      plannedCheckInAt, plannedCheckOutAt, priceCents: d.priceCents ?? null,
      needs: d.needs || null, customerNotes: d.customerNotes || null, adminNotes: d.adminNotes || null, feedingNotes: d.feedingNotes || null,
    }).returning();
    await tx.insert(boardingEvents).values({
      boardingId: boarding.id, actorId: req.user!.id, action: "creata_dal_salone",
      message: "Soggiorno inserito direttamente dall’agenda.",
      data: { checkInAt: plannedCheckInAt, checkOutAt: plannedCheckOutAt },
    });
    return { ...boarding, dogName: dog.name };
  });
  await audit(req, "boarding_create_from_agenda", "boarding", result.id, { customerId: d.customerId, dogId: d.dogId, startDate: d.startDate, endDate: d.endDate });
  res.status(201).json(result);
}));

r.get("/boarding", requirePerm("pensione"), h(async (req, res) => {
  const q = z.object({ status: z.string().max(20).optional(), from: zDay.optional(), to: zDay.optional() }).parse(req.query);
  const conditions: any[] = [];
  if (q.status) conditions.push(eq(boardingRequests.status, q.status));
  if (q.from) conditions.push(lte(boardingRequests.startDate, q.to || q.from));
  if (q.to) conditions.push(gte(boardingRequests.endDate, q.from || q.to));
  const rows = await db.select({ b: boardingRequests, dogName: dogs.name, dogSize: dogs.size, customer: sql<string>`${users.firstName} || ' ' || ${users.lastName}`, phone: users.phone })
    .from(boardingRequests).innerJoin(dogs, eq(dogs.id, boardingRequests.dogId)).innerJoin(users, eq(users.id, boardingRequests.customerId))
    .where(conditions.length ? and(...conditions) : undefined).orderBy(desc(boardingRequests.startDate)).limit(300);
  const ids = rows.map((x) => x.b.id);
  const [events, paid] = ids.length ? await Promise.all([
    db.select().from(boardingEvents).where(inArray(boardingEvents.boardingId, ids)).orderBy(asc(boardingEvents.id)),
    paidAmountsFor("boardingId", ids),
  ]) : [[], new Map<number, number>()];
  res.json(rows.map((x) => ({
    ...x.b, dogName: x.dogName, dogSize: x.dogSize, customer: x.customer, phone: x.phone,
    paidCents: paid.get(x.b.id) || 0,
    outstandingCents: Math.max(0, (x.b.priceCents || 0) - (paid.get(x.b.id) || 0)),
    events: events.filter((e) => e.boardingId === x.b.id),
  })));
}));

/** Azioni del salone: accettare, rifiutare, chiedere informazioni, proporre nuove date. Mai conferme automatiche. */
r.post("/boarding/:id/action", requirePerm("pensione"), h(async (req, res) => {
  const bid = id(req.params.id);
  const d = z.object({
    action: z.enum(["accetta", "rifiuta", "chiedi_info", "proponi_date", "in_corso", "completa", "annulla"]),
    message: zOptStr(2000), priceCents: z.number().int().min(0).nullable().optional(), startDate: zDay.optional(), endDate: zDay.optional(),
  }).parse(req.body);
  const map: Record<string, string> = { accetta: "confermata", rifiuta: "rifiutata", chiedi_info: "info_richieste", proponi_date: "proposta", in_corso: "in_corso", completa: "completata", annulla: "annullata" };
  if (d.action === "completa") throw new HttpError(400, "Per chiudere il soggiorno usa il riepilogo finale: aggiunge extra e incasso in modo atomico.");
  const settings = await getSettings();
  const b = await db.transaction(async (tx) => {
    const [b0] = await tx.select().from(boardingRequests).where(eq(boardingRequests.id, bid)).for("update");
    if (!b0) throw new HttpError(404, "Richiesta non trovata");
    if (["rifiutata", "annullata", "completata"].includes(b0.status)) throw new HttpError(400, "Richiesta già chiusa");
    const pendingStatuses = ["richiesta", "info_richieste", "proposta"];
    if (["accetta", "rifiuta", "chiedi_info", "proponi_date"].includes(d.action) && !pendingStatuses.includes(b0.status))
      throw new HttpError(409, "Questa azione è disponibile solo per una richiesta in attesa.");
    if (d.action === "in_corso" && b0.status !== "confermata")
      throw new HttpError(409, "Il soggiorno può iniziare solo dopo la conferma.");
    if (d.action === "accetta" && settings.boarding.capacityDogs != null) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"boarding-capacity"}))`);
      const effectiveStart = b0.status === "proposta" && b0.proposedStart ? b0.proposedStart : b0.startDate;
      const effectiveEnd = b0.status === "proposta" && b0.proposedEnd ? b0.proposedEnd : b0.endDate;
      const proposedInterval = boardingInterval(effectiveStart, effectiveEnd, b0.plannedCheckInAt, b0.plannedCheckOutAt);
      await assertBoardingCapacity(tx, proposedInterval, settings.boarding.capacityDogs, bid);
    }
    const patch: any = { status: map[d.action], updatedAt: new Date(), lastMessage: d.message ?? null };
    if (d.priceCents !== undefined) patch.priceCents = d.priceCents;
    if (d.action === "chiedi_info" && !d.message) throw new HttpError(400, "Scrivi le informazioni da chiedere al cliente");
    if (d.action === "proponi_date") {
      if (!d.startDate || !d.endDate || d.endDate < d.startDate) throw new HttpError(400, "Indica le nuove date proposte");
      const interval = boardingInterval(d.startDate, d.endDate, b0.plannedCheckInAt, b0.plannedCheckOutAt);
      if (interval.endAt <= interval.startAt) throw new HttpError(400, "Con gli orari attuali l’uscita deve seguire l’ingresso.");
      Object.assign(patch, { proposedStart: d.startDate, proposedEnd: d.endDate });
    }
    if (d.action === "accetta" && b0.status === "proposta" && b0.proposedStart && b0.proposedEnd) {
      const interval = boardingInterval(b0.proposedStart, b0.proposedEnd, b0.plannedCheckInAt, b0.plannedCheckOutAt);
      if (interval.endAt <= interval.startAt) throw new HttpError(400, "Gli orari pianificati non sono validi per le nuove date.");
      Object.assign(patch, { startDate: b0.proposedStart, endDate: b0.proposedEnd,
        plannedCheckInAt: interval.startAt, plannedCheckOutAt: interval.endAt, proposedStart: null, proposedEnd: null });
    }
    if (d.action === "in_corso") patch.actualCheckInAt = new Date();
    const [b1] = await tx.update(boardingRequests).set(patch).where(eq(boardingRequests.id, bid)).returning();
    await tx.insert(boardingEvents).values({ boardingId: bid, actorId: req.user!.id, action: d.action, message: d.message, data: { priceCents: d.priceCents, startDate: d.startDate, endDate: d.endDate } });
    return b1;
  });
  const [c] = await db.select().from(users).where(eq(users.id, b.customerId));
  const [dog] = await db.select().from(dogs).where(eq(dogs.id, b.dogId));
  if (c) await notifyUser(c, {
    title: `Pensione casalinga: ${BOARDING_STATUS[b.status]}`, body: d.message || `Soggiorno dal ${b.startDate} al ${b.endDate}.`, url: "/account/pensione",
    template: "pensione_aggiornamento", vars: { cane: dog?.name, stato: BOARDING_STATUS[b.status], date: d.action === "proponi_date" ? `nuove date proposte: ${b.proposedStart} → ${b.proposedEnd}` : `${b.startDate} → ${b.endDate}`, messaggio: d.message ?? "" },
  });
  await audit(req, "boarding_" + d.action, "boarding", bid, d);
  res.json(b);
}));

r.post("/boarding/:id/finish", requirePerm("pensione", "pagamenti"), h(async (req, res) => {
  const bid = id(req.params.id);
  const d = z.object({
    checkoutDate: zDay, checkoutTime: zTime,
    extras: z.array(z.object({ name: z.string().trim().min(1).max(120), priceCents: z.number().int().min(0).max(10_000_000) })).max(30).default([]),
    amountCents: z.number().int().min(0).max(10_000_000).default(0),
    method: z.enum(["contanti", "pos", "satispay", "bonifico_istantaneo", "bonifico", "altro"]).optional(),
    methodLabel: zOptStr(60), note: zOptStr(1000), requestKey: z.string().uuid(),
  }).parse(req.body);
  const checkoutAt = romeToDate(d.checkoutDate, d.checkoutTime);
  const result = await db.transaction(async (tx) => {
    const [b] = await tx.select().from(boardingRequests).where(eq(boardingRequests.id, bid)).for("update");
    if (!b) throw new HttpError(404, "Soggiorno non trovato.");
    if (b.status === "completata") {
      const [prior] = await tx.select().from(boardingEvents).where(and(eq(boardingEvents.boardingId, bid), eq(boardingEvents.action, "fine_soggiorno")));
      if (prior?.data?.requestKey === d.requestKey) return { boarding: b, duplicate: true };
      throw new HttpError(409, "Il soggiorno è già stato chiuso.");
    }
    // Il soggiorno confermato si può chiudere anche se nessuno ha premuto "Soggiorno iniziato":
    // in negozio il cane esce solo dopo il pagamento, l'ingresso diventa quello pianificato.
    if (!["confermata", "in_corso"].includes(b.status)) throw new HttpError(400, "Puoi chiudere solo un soggiorno confermato o in corso.");
    const checkInAt = b.actualCheckInAt ?? b.plannedCheckInAt ?? romeToDate(b.startDate, "09:00");
    if (checkoutAt < checkInAt) throw new HttpError(400, "L’uscita non può precedere l’ingresso.");
    const [paid] = await tx.select({ total: sql<number>`coalesce(sum(case when ${payments.kind}='rimborso' then -${payments.amountCents} else ${payments.amountCents} end), 0)::int` })
      .from(payments).where(and(eq(payments.boardingId, bid), eq(payments.status, "pagato")));
    let settlement: ReturnType<typeof boardingSettlement>;
    try { settlement = boardingSettlement(b.priceCents || 0, paid?.total || 0, d.extras, d.amountCents); }
    catch (error: any) { throw new HttpError(400, error?.message || "Verifica importi e residuo."); }
    const { extrasCents, totalCents } = settlement;
    if (d.amountCents > 0 && !d.method) throw new HttpError(400, "Seleziona il metodo di pagamento.");
    const [updated] = await tx.update(boardingRequests).set({
      status: "completata", priceCents: totalCents, actualCheckInAt: checkInAt, actualCheckOutAt: checkoutAt, updatedAt: new Date(),
    }).where(eq(boardingRequests.id, bid)).returning();
    if (d.amountCents > 0) await tx.insert(payments).values({
      boardingId: bid, customerId: b.customerId, kind: paid?.total ? "saldo" : "totale",
      method: d.method!, methodLabel: d.method === "altro" ? d.methodLabel || null : null,
      amountCents: d.amountCents, status: d.method?.startsWith("bonifico") ? "in_attesa" : "pagato",
      paidAt: d.method?.startsWith("bonifico") ? null : new Date(), note: d.note || null, requestKey: d.requestKey, createdBy: req.user!.id,
    });
    await tx.insert(boardingEvents).values({
      boardingId: bid, actorId: req.user!.id, action: "fine_soggiorno", message: d.note || null,
      data: { requestKey: d.requestKey, checkoutAt, extras: d.extras, previousPriceCents: b.priceCents || 0, extraCents: extrasCents, totalCents, amountCents: d.amountCents, method: d.method || null },
    });
    return { boarding: updated, duplicate: false };
  });
  if (!result.duplicate) await audit(req, "boarding_finish", "boarding", bid, { extrasCount: d.extras.length, amountCents: d.amountCents });
  res.json(result);
}));

r.patch("/boarding/:id", requirePerm("pensione"), h(async (req, res) => {
  const bid = id(req.params.id);
  const d = z.object({
    priceCents: z.number().int().min(0).nullable().optional(), adminNotes: zOptStr(4000), feedingNotes: zOptStr(2000),
    plannedCheckInDate: zDay.optional(), plannedCheckInTime: zTime.optional(), plannedCheckOutDate: zDay.optional(), plannedCheckOutTime: zTime.optional(),
  }).parse(req.body);
  const checkInGiven = d.plannedCheckInDate || d.plannedCheckInTime;
  const checkOutGiven = d.plannedCheckOutDate || d.plannedCheckOutTime;
  if (checkInGiven && (!d.plannedCheckInDate || !d.plannedCheckInTime)) throw new HttpError(400, "Per pianificare l’ingresso indica data e ora.");
  if (checkOutGiven && (!d.plannedCheckOutDate || !d.plannedCheckOutTime)) throw new HttpError(400, "Per pianificare l’uscita indica data e ora.");
  const b = await db.transaction(async (tx) => {
    const [before] = await tx.select().from(boardingRequests).where(eq(boardingRequests.id, bid)).for("update");
    if (!before) throw new HttpError(404, "Richiesta non trovata");
    const patch: any = { ...d, updatedAt: new Date() };
    if (checkInGiven) { patch.plannedCheckInAt = romeToDate(d.plannedCheckInDate!, d.plannedCheckInTime!); delete patch.plannedCheckInDate; delete patch.plannedCheckInTime; }
    if (checkOutGiven) { patch.plannedCheckOutAt = romeToDate(d.plannedCheckOutDate!, d.plannedCheckOutTime!); delete patch.plannedCheckOutDate; delete patch.plannedCheckOutTime; }
    const finalCheckIn = patch.plannedCheckInAt ?? before.plannedCheckInAt;
    const finalCheckOut = patch.plannedCheckOutAt ?? before.plannedCheckOutAt;
    if (finalCheckIn && finalCheckOut && finalCheckOut <= finalCheckIn) throw new HttpError(400, "L’uscita pianificata deve seguire l’ingresso.");
    if (checkInGiven || checkOutGiven) {
      const fallbackInterval = boardingInterval(before.startDate, before.endDate, before.plannedCheckInAt, before.plannedCheckOutAt);
      const effectiveCheckIn = finalCheckIn ?? fallbackInterval.startAt;
      const effectiveCheckOut = finalCheckOut ?? fallbackInterval.endAt;
      if (["confermata", "in_corso"].includes(before.status)) {
        const settings = await getSettings();
        if (settings.boarding.capacityDogs != null) {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"boarding-capacity"}))`);
          await assertBoardingCapacity(tx, { startAt: effectiveCheckIn, endAt: effectiveCheckOut }, settings.boarding.capacityDogs, bid);
        }
      }
      patch.startDate = dateToRome(effectiveCheckIn).day;
      patch.endDate = dateToRome(effectiveCheckOut).day;
    }
    const [updated] = await tx.update(boardingRequests).set(patch).where(eq(boardingRequests.id, bid)).returning();
    return updated;
  });
  await audit(req, "update", "boarding", bid, d);
  res.json(b);
}));

export default r;
