import { Router } from "express";
import multer from "multer";
import QRCode from "qrcode";
import crypto from "node:crypto";
import { z } from "zod";
import { desc, eq, sql, and, ilike, or, asc } from "drizzle-orm";
import { db } from "../../db";
import { auditLog, emailQueue, pushLog, privacyContacts, privacyContactHistory, contactImports, consentPolicies, customerConsents, users, cookieChoices, pages } from "../../../shared/schema";
import { requirePerm, requireAdmin } from "../../auth";
import { audit } from "../../services/audit";
import { retryEmail } from "../../services/email";
import { recordConsent } from "../../services/consents";
import { crud } from "../../crud";
import { exportAll } from "../../backup";
import { parseCsv, truthy, normalizePhone } from "../../logic";
import { h, HttpError, id, paging, toCsv, zOptStr } from "../../util";

const r = Router();
const csvUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

r.get("/audit", requireAdmin, h(async (req, res) => {
  const { pageSize, offset, page } = paging(req);
  const entity = req.query.entity ? String(req.query.entity) : null;
  const rows = await db.select({ l: auditLog, actor: sql<string>`${users.firstName} || ' ' || ${users.lastName}` }).from(auditLog).leftJoin(users, eq(users.id, auditLog.actorId))
    .where(entity ? eq(auditLog.entity, entity) : undefined).orderBy(desc(auditLog.id)).limit(pageSize).offset(offset);
  res.json({ rows: rows.map((x) => ({ ...x.l, actor: x.actor })), page, pageSize });
}));

// ---------- registro email (coda) e push ----------
r.get("/email-log", requirePerm("marketing", "impostazioni"), h(async (req, res) => {
  const { pageSize, offset, page } = paging(req);
  const status = req.query.status ? String(req.query.status) : null;
  const rows = await db.select({ id: emailQueue.id, toEmail: emailQueue.toEmail, subject: emailQueue.subject, template: emailQueue.template, status: emailQueue.status, attempts: emailQueue.attempts,
    lastError: emailQueue.lastError, createdAt: emailQueue.createdAt, sentAt: emailQueue.sentAt, nextAttemptAt: emailQueue.nextAttemptAt })
    .from(emailQueue).where(status ? eq(emailQueue.status, status) : undefined).orderBy(desc(emailQueue.id)).limit(pageSize).offset(offset);
  res.json({ rows, page, pageSize });
}));
r.post("/email-log/:id/retry", requirePerm("marketing", "impostazioni"), h(async (req, res) => {
  await retryEmail(id(req.params.id));
  res.json({ ok: true });
}));
r.get("/push-log", requirePerm("marketing", "impostazioni"), h(async (req, res) => {
  const { pageSize, offset, page } = paging(req);
  const rows = await db.select({ l: pushLog, name: sql<string>`${users.firstName} || ' ' || ${users.lastName}` }).from(pushLog).leftJoin(users, eq(users.id, pushLog.userId)).orderBy(desc(pushLog.id)).limit(pageSize).offset(offset);
  res.json({ rows: rows.map((x) => ({ ...x.l, name: x.name })), page, pageSize });
}));

/** Backup completo in JSON (scaricabile). Per backup su file vedi `npm run db:backup`. */
r.get("/backup", requireAdmin, h(async (req, res) => {
  const data = await exportAll();
  await audit(req, "backup_download", "system", null);
  res.setHeader("Content-Disposition", `attachment; filename="dogs-planet-backup-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json(data);
}));

// ---------- informative e versioni ----------
r.use("/consent-policies", crud({
  table: consentPolicies, entity: "consent_policy", perm: "privacy", order: [{ col: "kind", dir: "asc" }, { col: "publishedAt", dir: "desc" }],
  schema: z.object({ kind: z.enum(["privacy", "marketing", "cookie", "condizioni"]), version: z.string().trim().min(1).max(20), summary: zOptStr(4000), active: z.boolean().default(true) }),
}));

r.get("/consents", requirePerm("privacy"), h(async (req, res) => {
  const { pageSize, offset, page } = paging(req);
  const rows = await db.select({ c: customerConsents, name: sql<string>`${users.firstName} || ' ' || ${users.lastName}`, email: users.email }).from(customerConsents)
    .leftJoin(users, eq(users.id, customerConsents.userId)).orderBy(desc(customerConsents.id)).limit(pageSize).offset(offset);
  res.json({ rows: rows.map((x) => ({ ...x.c, name: x.name, email: x.email })), page, pageSize });
}));

r.get("/cookie-choices",requirePerm("privacy","impostazioni"),h(async(_req,res)=>{
  res.json(await db.select().from(cookieChoices).orderBy(desc(cookieChoices.id)).limit(100));
}));

// ---------- contatti privacy: predisposizione all'importazione (punto 25) ----------
r.get("/privacy-contacts", requirePerm("privacy"), h(async (req, res) => {
  const { pageSize, offset, page } = paging(req);
  const q = String(req.query.q || "").trim();
  const where = and(q ? or(ilike(privacyContacts.email, `%${q}%`), ilike(privacyContacts.lastName, `%${q}%`), ilike(privacyContacts.phone, `%${q}%`)) : undefined,
    req.query.marketingStatus ? eq(privacyContacts.marketingStatus, String(req.query.marketingStatus)) : undefined);
  const [rows, [{ count }], imports] = await Promise.all([
    db.select().from(privacyContacts).where(where).orderBy(desc(privacyContacts.id)).limit(pageSize).offset(offset),
    db.select({ count: sql<number>`count(*)::int` }).from(privacyContacts).where(where),
    db.select().from(contactImports).orderBy(desc(contactImports.id)).limit(20),
  ]);
  res.json({ rows: rows.map(({ shareTokenHash, ...row }) => ({ ...row, hasShareLink: !!shareTokenHash })), total: count, page, pageSize, imports });
}));

function privacyLinkHash(token: string) { return crypto.createHash("sha256").update(token).digest("hex"); }

r.post("/privacy-contacts/:id/share-link", requirePerm("privacy"), h(async (req, res) => {
  const contactId = id(req.params.id);
  const [contact] = await db.select({ id: privacyContacts.id }).from(privacyContacts).where(eq(privacyContacts.id, contactId));
  if (!contact) throw new HttpError(404, "Contatto non trovato.");
  const [policy] = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.slug, "privacy-policy"), eq(pages.published, true)));
  if (!policy) throw new HttpError(409, "Prima di generare il link, pubblica l'informativa privacy completa e convalidata.");
  const token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = privacyLinkHash(token);
  await db.update(privacyContacts).set({
    shareTokenHash: tokenHash, shareTokenIssuedAt: new Date(), shareTokenRevokedAt: null, updatedAt: new Date(),
  }).where(eq(privacyContacts.id, contactId));
  const configured = process.env.PUBLIC_URL?.trim().replace(/\/+$/, "");
  const origin = configured || `${req.protocol}://${req.get("host")}`;
  const url = `${origin}/privacy-consent/${token}`;
  const qrDataUrl = await QRCode.toDataURL(url, { width: 280, margin: 2, errorCorrectionLevel: "M" });
  await audit(req, "privacy_link_create", "privacy_contact", contactId, { tokenHashPrefix: tokenHash.slice(0, 12) });
  res.set("Cache-Control", "no-store").json({ url, qrDataUrl });
}));

r.post("/privacy-contacts/:id/share-link/revoke", requirePerm("privacy"), h(async (req, res) => {
  const contactId = id(req.params.id);
  const [row] = await db.update(privacyContacts).set({
    shareTokenHash: null, shareTokenRevokedAt: new Date(), updatedAt: new Date(),
  }).where(eq(privacyContacts.id, contactId)).returning({ id: privacyContacts.id });
  if (!row) throw new HttpError(404, "Contatto non trovato.");
  await audit(req, "privacy_link_revoke", "privacy_contact", contactId);
  res.json({ ok: true });
}));

r.get("/privacy-contacts/:id/history", requirePerm("privacy"), h(async (req, res) => {
  res.json(await db.select().from(privacyContactHistory).where(eq(privacyContactHistory.contactId, id(req.params.id))).orderBy(asc(privacyContactHistory.id)));
}));

/** Aggiornamento manuale degli stati (es. presa visione, revoca) con storico. */
r.patch("/privacy-contacts/:id", requirePerm("privacy"), h(async (req, res) => {
  const cid = id(req.params.id);
  const d = z.object({
    privacyStatus: z.enum(["non_inviata", "inviata", "presa_visione", "accettata", "rifiutata"]).optional(), privacyVersion: zOptStr(20),
    marketingStatus: z.enum(["non_richiesto", "da_verificare", "concesso", "negato", "revocato"]).optional(), consentProof: zOptStr(2000),
  }).parse(req.body);
  if (d.marketingStatus === "concesso" && !d.consentProof) throw new HttpError(400, "Per registrare il consenso marketing indica fonte e prova del consenso");
  const [before] = await db.select().from(privacyContacts).where(eq(privacyContacts.id, cid));
  if (!before) throw new HttpError(404, "Contatto non trovato");
  const patch: any = { ...d, updatedAt: new Date() };
  if (d.privacyStatus === "presa_visione" || d.privacyStatus === "accettata") patch.privacySeenAt = before.privacySeenAt ?? new Date();
  if (d.marketingStatus === "concesso") { patch.marketingConsentAt = new Date(); patch.consentMarketing = true; patch.revokedAt = null; }
  if (d.marketingStatus === "revocato") { patch.revokedAt = new Date(); patch.consentMarketing = false; }
  const [c] = await db.update(privacyContacts).set(patch).where(eq(privacyContacts.id, cid)).returning();
  await db.insert(privacyContactHistory).values({ contactId: cid, actorId: req.user!.id, changes: { before: { privacyStatus: before.privacyStatus, marketingStatus: before.marketingStatus }, after: d } });
  if (d.marketingStatus && d.marketingStatus !== before.marketingStatus && ["concesso", "revocato", "negato"].includes(d.marketingStatus)) {
    await recordConsent(null, { privacyContactId: cid, userId: c.linkedUserId, kind: "marketing", granted: d.marketingStatus === "concesso", source: "contatto_importato", proof: d.consentProof, policyVersion: d.privacyVersion, createdBy: req.user!.id });
    // il consenso si propaga al cliente collegato solo se esplicitamente concesso o revocato
    if (c.linkedUserId) await db.update(users).set({ consentMarketing: d.marketingStatus === "concesso", consentDate: new Date() }).where(eq(users.id, c.linkedUserId));
  }
  await audit(req, "privacy_update", "privacy_contact", cid, d);
  const { shareTokenHash: _shareTokenHash, ...safeContact } = c;
  res.json(safeContact);
}));

/**
 * Importazione CSV (predisposizione): validazione, riconoscimento duplicati prudenti,
 * collegamento soltanto con identificativo esterno e fonte coerenti, registro importazioni e storico. I contatti importati NON sono mai autorizzati
 * al marketing in automatico: un consenso dichiarato nel file resta "da verificare".
 * Colonne: id_esterno, nome, cognome, email, telefono, stato_informativa, versione_informativa, data_presa_visione,
 *          consenso_marketing, data_consenso, fonte, prova_consenso
 */
r.post("/privacy-contacts/import", requirePerm("privacy"), csvUpload.single("file"), h(async (req, res) => {
  if (!req.file) throw new HttpError(400, "Carica un file CSV o XLSX.");
  const isXlsx = req.file.originalname.toLowerCase().endsWith(".xlsx");
  let rowsCsv: string[][];
  if (isXlsx) {
    const excel: any = await import("exceljs");
    const Workbook = excel.Workbook || excel.default?.Workbook;
    if (typeof Workbook !== "function") throw new HttpError(500, "Lettura dei file Excel non disponibile.");
    const workbook = new Workbook();
    await workbook.xlsx.load(req.file.buffer as any);
    const sheet = workbook.worksheets[0];
    if (!sheet) throw new HttpError(400, "Il file Excel non contiene un foglio.");
    rowsCsv = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      rowsCsv.push(Array.from({ length: row.cellCount }, (_, i) => row.getCell(i + 1).text || ""));
    });
  } else {
    rowsCsv = parseCsv(req.file.buffer.toString("utf8").replace(/^\uFEFF/, ""));
  }
  if (rowsCsv.length < 2) throw new HttpError(400, "Il file non contiene righe");
  const head = rowsCsv[0].map((x) => x.trim().toLowerCase().replace(/\s+/g, "_"));
  const col = (...names: string[]) => head.findIndex((x) => names.includes(x));
  const ix = {
    ext: col("id_esterno", "external_id", "id"), first: col("nome", "first_name"), last: col("cognome", "last_name"), email: col("email", "e-mail", "mail"),
    phone: col("telefono", "cellulare", "phone"), pst: col("stato_informativa"), pver: col("versione_informativa"), pseen: col("data_presa_visione"),
    cm: col("consenso_marketing", "marketing"), date: col("data_consenso", "data"), src: col("fonte", "source", "provenienza"), proof: col("prova_consenso", "prova"),
  };
  if (ix.email < 0 && ix.phone < 0) throw new HttpError(400, "Serve almeno una colonna email o telefono");
  const source = String(req.body.source || "").trim().slice(0, 80) || "import_csv";
  const [imp] = await db.insert(contactImports).values({ filename: req.file.originalname.slice(0, 255), source, rowsTotal: rowsCsv.length - 1, createdBy: req.user!.id }).returning();
  const stats = { imported: 0, updated: 0, skipped: 0, linked: 0, duplicates: 0 };
  const errors: { row: number; error: string }[] = [];
  const seen = new Set<string>();
  for (const [i, r0] of rowsCsv.slice(1).entries()) {
    const n = i + 2;
    const get = (k: number) => (k >= 0 ? (r0[k] || "").trim() : "");
    const email = get(ix.email).toLowerCase() || null;
    const phone = get(ix.phone) || null;
    const ext = get(ix.ext) || null;
    if (!email && !phone) { stats.skipped++; errors.push({ row: n, error: "email e telefono mancanti" }); continue; }
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { stats.skipped++; errors.push({ row: n, error: `email non valida: ${email}` }); continue; }
    if (phone && normalizePhone(phone).length < 6) { stats.skipped++; errors.push({ row: n, error: `telefono non valido: ${phone}` }); continue; }
    const norm = phone ? normalizePhone(phone) : null;
    const rowSource = get(ix.src) || source;
    const declaredMkt = truthy(get(ix.cm));
    const seenKeys = [ext ? `id:${rowSource}:${ext}` : "", email ? `email:${email}` : "", norm ? `phone:${norm}` : ""].filter(Boolean);
    if (seenKeys.some((key) => seen.has(key))) {
      stats.skipped++; stats.duplicates++; errors.push({ row: n, error: "duplicato nel file: verifica manuale richiesta" }); continue;
    }
    seenKeys.forEach((key) => seen.add(key));
    const [sameExternal] = ext ? await db.select().from(privacyContacts).where(and(eq(privacyContacts.externalId, ext), eq(privacyContacts.source, rowSource))).limit(1) : [];
    const candidates = await db.select({ id: privacyContacts.id }).from(privacyContacts).where(or(
      email ? sql`lower(${privacyContacts.email}) = ${email}` : sql`false`,
      norm ? sql`regexp_replace(coalesce(${privacyContacts.phone}, ''), '\\D', '', 'g') in (${norm}, ${"39" + norm})` : sql`false`,
    )).limit(10);
    const otherContact = candidates.some((c) => c.id !== sameExternal?.id);
    const [existingUser] = await db.select({ id: users.id }).from(users).where(and(eq(users.role, "customer"), or(
      email ? sql`lower(${users.email}) = ${email}` : sql`false`,
      norm ? sql`regexp_replace(coalesce(${users.phone}, ''), '\\D', '', 'g') in (${norm}, ${"39" + norm})` : sql`false`,
    ))).limit(1);
    const userConflict = !!existingUser && existingUser.id !== sameExternal?.linkedUserId;
    if (otherContact || userConflict) {
      stats.skipped++; stats.duplicates++;
      errors.push({ row: n, error: "possibile contatto/cliente esistente: nessun collegamento automatico; verifica manuale richiesta" });
      continue;
    }
    const values: any = {
      firstName: get(ix.first) || null, lastName: get(ix.last) || null, email, phone,
      externalId: ext, source: rowSource, importId: imp.id,
      // Una dichiarazione nel file non prova presa visione né consenso.
      privacyStatus: "non_inviata", privacyVersion: null, privacySeenAt: null,
      consentProof: null, consentMarketing: false, marketingStatus: declaredMkt ? "da_verificare" : "non_richiesto",
      consentDate: null, updatedAt: new Date(),
    };
    if (sameExternal) {
      const [updated] = await db.update(privacyContacts).set({
        firstName: values.firstName, lastName: values.lastName, email, phone,
        importId: imp.id, updatedAt: new Date(),
        ...(!["concesso", "revocato", "negato"].includes(sameExternal.marketingStatus) && declaredMkt ? { marketingStatus: "da_verificare" } : {}),
      }).where(eq(privacyContacts.id, sameExternal.id)).returning({ id: privacyContacts.id });
      await db.insert(privacyContactHistory).values({ contactId: updated.id, actorId: req.user!.id, importId: imp.id, changes: { tipo: "aggiornamento_import_con_id_esterno", campi: ["nome", "cognome", "email", "telefono"], marketingDeclarationUnverified: declaredMkt } });
      stats.updated++;
    } else {
      const [c] = await db.insert(privacyContacts).values(values).returning();
      await db.insert(privacyContactHistory).values({ contactId: c.id, actorId: req.user!.id, importId: imp.id, changes: { tipo: "importazione_senza_consensi_verificati", marketingDeclarationUnverified: declaredMkt } });
      stats.imported++;
    }
  }
  await db.update(contactImports).set({ ...stats, errors: errors.slice(0, 500) }).where(eq(contactImports.id, imp.id));
  await audit(req, "privacy_import", "privacy_contacts", imp.id, { ...stats, file: req.file.originalname });
  res.json({ importId: imp.id, ...stats, errors: errors.slice(0, 50) });
}));

r.get("/privacy-contacts/export.csv", requirePerm("privacy"), h(async (_req, res) => {
  const rows = await db.select().from(privacyContacts).orderBy(desc(privacyContacts.id));
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="contatti-privacy.csv"');
  res.send(toCsv(rows.map((c) => ({
    id: c.id, id_esterno: c.externalId, nome: c.firstName, cognome: c.lastName, email: c.email, telefono: c.phone, provenienza: c.source, data_importazione: c.importedAt,
    stato_informativa: c.privacyStatus, versione_informativa: c.privacyVersion, data_presa_visione: c.privacySeenAt, stato_marketing: c.marketingStatus,
    data_consenso: c.marketingConsentAt, prova_consenso: c.consentProof, data_revoca: c.revokedAt, cliente_collegato: c.linkedUserId,
  }))));
}));

export default r;
