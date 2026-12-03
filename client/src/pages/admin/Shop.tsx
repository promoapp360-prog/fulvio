import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Plus } from "lucide-react";
import { PageTitle, Spinner, Empty, Field, ErrorBox, Tabs, Modal, MoneyInput, useToast } from "@/components/ui";
import ResourceManager from "@/components/ResourceManager";
import { get, post, patch } from "@/lib/api";
import { fmtDateTime, fmtDay, fmtDate, todayISO, romeParts } from "@/lib/format";
import { euro, ORDER_STATUS, BOARDING_STATUS, SIZE_LABELS, PAYMENT_METHODS } from "@shared/constants";
import { boardingSettlement } from "@shared/boarding-settlement";
import { UploadButton } from "./Content";
import { useMe } from "@/lib/auth";
import CollectPayment from "./CollectPayment";

export function Products() {
  const { data: me } = useMe();
  const [tab, setTab] = useState("prodotti");
  const [variantsOf, setVariantsOf] = useState<any>(null);
  const { data: sup } = useQuery<any>({ queryKey: ["suppliers-all"], queryFn: () => get("/api/admin/suppliers?pageSize=100").catch(() => ({ rows: [] })) });
  const { data: cats } = useQuery<any>({ queryKey: ["/api/admin/categories", "all"], queryFn: () => get("/api/admin/categories?pageSize=100") });
  const { data: ps } = useQuery<any>({ queryKey: ["public-settings"], queryFn: () => get("/api/public/settings") });
  return (
    <div>
      {!ps?.site?.shopEnabled && <p className="mb-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">#LaPappadiPoppy è ancora <b>Coming Soon</b> sul sito pubblico. Puoi preparare il catalogo ed attivarlo da Contenuti sito → Home e banner.</p>}
      <Tabs value={tab} onChange={setTab} items={[{ value: "prodotti", label: "Prodotti" }, { value: "categorie", label: "Categorie" }]} />
      {tab === "categorie" ? (
        <ResourceManager title="Categorie" endpoint="/api/admin/categories" defaults={{ sortOrder: 0, active: true }}
          fields={[{ name: "name", label: "Nome", required: true }, { name: "sortOrder", label: "Ordine", type: "number" }, { name: "active", label: "Attiva", type: "checkbox" }]}
          columns={[{ key: "name", label: "Categoria" }, { key: "sortOrder", label: "Ordine" }, { key: "active", label: "Attiva", render: (r) => (r.active ? "✓" : "—") }]} />
      ) : (
        <ResourceManager title="Prodotti" subtitle="Catalogo condiviso da shop, magazzino, statistiche e Fidelity (alimenti e Private Label già predisposti)" endpoint="/api/admin/products" searchable
          toolbar={<UploadButton label="Carica foto prodotto" />}
          defaults={{ category: cats?.rows?.[0]?.name || "Accessori", brand: "", priceCents: 0, vatRate: 22, minStock: 0, isFood: false, privateLabel: false, earnsPoints: true, visibleOnline: true, active: true }}
          fields={[
            { name: "name", label: "Nome", required: true }, { name: "brand", label: "Marca", nullable: true }, { name: "category", label: "Categoria", type: cats?.rows?.length ? "select" : "text", required: true, options: (cats?.rows || []).map((c: any) => c.name) },
            { name: "priceCents", label: "Prezzo di vendita", type: "money", required: true }, { name: "salePriceCents", label: "Prezzo scontato", type: "money" },
            ...(me?.role === "admin" ? [{ name: "costCents", label: "Costo d'acquisto", type: "money" }] : []), { name: "vatRate", label: "IVA %", type: "number" },
            { name: "sku", label: "Codice (SKU)", nullable: true }, { name: "barcode", label: "Codice a barre", nullable: true },
            { name: "minStock", label: "Scorta minima", type: "number" },
            { name: "supplierId", label: "Fornitore", type: "select", numeric: true, options: (sup?.rows || []).map((x: any) => ({ value: x.id, label: x.name })) },
            { name: "imageUrl", label: "URL immagine", nullable: true, full: true, hint: "Carica la foto con il pulsante in alto e incolla qui l'indirizzo" },
            { name: "description", label: "Descrizione", type: "textarea", nullable: true },
            { name: "isFood", label: "Alimento", type: "checkbox" }, { name: "privateLabel", label: "Private Label", type: "checkbox" }, { name: "earnsPoints", label: "Genera punti Fidelity", type: "checkbox" },
            { name: "visibleOnline", label: "Visibile nello shop", type: "checkbox" }, { name: "active", label: "Attivo", type: "checkbox" },
          ] as any}
          transform={(b) => ({ ...b, priceCents: b.priceCents ?? 0 })}
          columns={[
            { key: "name", label: "Prodotto", render: (r) => <><b>{r.name}</b><span className="block text-xs text-slate-500">{r.category}{r.sku ? ` · ${r.sku}` : ""}{r.isFood ? " · alimento" : ""}{r.privateLabel ? " · Private Label" : ""}</span></> },
            { key: "priceCents", label: "Prezzo", render: (r) => euro(r.salePriceCents ?? r.priceCents) },
            { key: "stock", label: "Giacenza", render: (r) => <span className={r.stock <= r.minStock ? "font-bold text-red-600" : ""}>{r.stock}</span> },
            { key: "visibleOnline", label: "Online", render: (r) => (r.visibleOnline && r.active ? "✓" : "—") },
            { key: "variants", label: "Varianti", render: (r) => <button className="btn-ghost btn-sm" onClick={() => setVariantsOf(r)}>Gestisci</button> },
          ]}
        />
      )}
      {variantsOf && <VariantsModal product={variantsOf} onClose={() => setVariantsOf(null)} />}
    </div>
  );
}

function VariantsModal({ product, onClose }: { product: any; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: me } = useMe();
  const { data } = useQuery<any[]>({ queryKey: ["variants", product.id], queryFn: () => get(`/api/admin/products/${product.id}/variants`) });
  const [f, setF] = useState<any>({ name: "", sku: "", priceCents: null, costCents: null, minStock: 0 });
  const add = async () => { try { await post(`/api/admin/products/${product.id}/variants`, { ...f, ...(me?.role === "admin" ? {} : { costCents: undefined }), sku: f.sku || null }); setF({ name: "", sku: "", priceCents: null, costCents: null, minStock: 0 }); qc.invalidateQueries({ queryKey: ["variants", product.id] }); } catch (e: any) { toast(e.message, "err"); } };
  const toggle = async (v: any) => { await patch(`/api/admin/variants/${v.id}`, { active: !v.active }); qc.invalidateQueries({ queryKey: ["variants", product.id] }); };
  return (
    <Modal open onClose={onClose} title={`Varianti – ${product.name}`} wide>
      <p className="mb-3 text-sm text-slate-600">Es. formati, taglie o gusti. Ogni variante ha prezzo (vuoto = prezzo del prodotto) e giacenza propri; le quantità si caricano dal Magazzino.</p>
      <div className="overflow-x-auto"><table className="table-dp mb-4"><thead><tr><th>Variante</th><th>SKU</th><th>Prezzo</th>{me?.role === "admin" && <th>Costo d'acquisto</th>}<th>Giacenza</th><th>Attiva</th></tr></thead>
        <tbody>{data?.map((v) => <tr key={v.id}><td>{v.name}</td><td>{v.sku}</td><td>{v.priceCents != null ? euro(v.priceCents) : "—"}</td>{me?.role === "admin" && <td>{v.costCents != null ? euro(v.costCents) : "—"}</td>}<td>{v.stock}</td><td><button className="btn-ghost btn-sm" onClick={() => toggle(v)}>{v.active ? "✓ disattiva" : "attiva"}</button></td></tr>)}</tbody></table></div>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-6 sm:items-end">
        <Field label="Nome" className="sm:col-span-2"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="SKU"><input className="input" value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value })} /></Field>
        <Field label="Prezzo"><MoneyInput value={f.priceCents} onChange={(v) => setF({ ...f, priceCents: v })} /></Field>
        {me?.role === "admin" && <Field label="Costo d'acquisto"><MoneyInput value={f.costCents} onChange={(v) => setF({ ...f, costCents: v })} /></Field>}
        <button className="btn-primary" disabled={!f.name} onClick={add}>Aggiungi</button>
      </div>
    </Modal>
  );
}

export function Stock() {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const [tab, setTab] = useState("movimenti");
  const { data: low } = useQuery<any[]>({ queryKey: ["stock-low"], queryFn: () => get("/api/admin/stock/low") });
  const { data: moves, isLoading } = useQuery<any[]>({ queryKey: ["stock-moves"], queryFn: () => get("/api/admin/stock/movements") });
  const [q, setQ] = useState("");
  const { data: prods } = useQuery<any>({ queryKey: ["stock-prod-search", q], queryFn: () => get(`/api/admin/products?q=${encodeURIComponent(q)}&pageSize=20`).catch(() => ({ rows: [] })), enabled: q.length >= 2 });
  const [f, setF] = useState<any>({ productId: null, variantId: null, productName: "", qty: "", kind: "carico", reference: "", note: "" });
  const { data: vars } = useQuery<any[]>({ queryKey: ["variants", f.productId], queryFn: () => get(`/api/admin/products/${f.productId}/variants`), enabled: !!f.productId });
  const [err, setErr] = useState<unknown>(null);
  const submit = async () => {
    setErr(null);
    try { await post("/api/admin/stock", { productId: f.productId, variantId: f.variantId ? Number(f.variantId) : null, qty: Number(f.qty), kind: f.kind, reference: f.reference || null, note: f.note || null }); toast("Movimento registrato"); setF({ productId: null, variantId: null, productName: "", qty: "", kind: "carico", reference: "", note: "" }); setQ(""); qc.invalidateQueries({ queryKey: ["stock-moves"] }); qc.invalidateQueries({ queryKey: ["stock-low"] }); qc.invalidateQueries({ queryKey: ["/api/admin/products"] }); }
    catch (e) { setErr(e); }
  };
  return (
    <div>
      <PageTitle title="Magazzino" subtitle="Carichi, scarichi, rettifiche, inventario e scorte minime. Le vendite online ed al banco scaricano in automatico.">
        {me?.role === "admin" && <><a href="/api/admin/stock/inventory?format=xlsx" className="btn-outline btn-sm"><Download size={14} /> Inventario Excel</a>
        <a href="/api/admin/stock/inventory?format=pdf" className="btn-outline btn-sm"><Download size={14} /> PDF</a></>}
      </PageTitle>
      <div className="card mb-5">
        <h2 className="mb-3 font-bold">Nuovo movimento</h2>
        <div className="grid gap-3 sm:grid-cols-5">
          <Field label="Prodotto" className="sm:col-span-2">
            {f.productId ? <p className="py-2 text-sm font-bold">{f.productName} <button className="ml-2 text-brand-blue underline" onClick={() => setF({ ...f, productId: null })}>cambia</button></p> : <>
              <input className="input" placeholder="Cerca nome o codice" value={q} onChange={(e) => setQ(e.target.value)} />
              {prods?.rows?.length > 0 && <div className="mt-1 max-h-40 overflow-y-auto rounded-xl border">{prods.rows.map((p: any) => <button key={p.id} className="block w-full px-3 py-1.5 text-left text-sm hover:bg-brand-sky" onClick={() => setF({ ...f, productId: p.id, productName: p.name })}>{p.name} <span className="text-xs text-slate-500">(giacenza {p.stock})</span></button>)}</div>}</>}
          </Field>
          <Field label="Tipo"><select className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="carico">Carico</option><option value="scarico">Scarico</option><option value="reso">Reso</option><option value="rettifica">Rettifica (+/-)</option><option value="inventario">Inventario (giacenza contata)</option></select></Field>
          {vars && vars.length > 0 && <Field label="Variante"><select className="input" value={f.variantId || ""} onChange={(e) => setF({ ...f, variantId: e.target.value })}><option value="">—</option>{vars.map((v) => <option key={v.id} value={v.id}>{v.name} (giac. {v.stock})</option>)}</select></Field>}
          <Field label={f.kind === "inventario" ? "Giacenza reale" : "Quantità"}><input type="number" className="input" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></Field>
          <Field label="Riferimento (DDT, fattura…)"><input className="input" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
        </div>
        <ErrorBox error={err} />
        <button className="btn-primary mt-3" disabled={!f.productId || !f.qty} onClick={submit}>Registra</button>
      </div>
      <Tabs value={tab} onChange={setTab} items={[{ value: "movimenti", label: "Ultimi movimenti" }, { value: "scorte", label: `Sotto scorta (${low?.length ?? 0})` }]} />
      {tab === "scorte" ? (!low?.length ? <Empty>Nessun prodotto sotto la scorta minima.</Empty> : (
        <table className="table-dp rounded-2xl bg-white"><thead><tr><th>Prodotto</th><th>Giacenza</th><th>Scorta minima</th></tr></thead><tbody>{low.map((p: any) => <tr key={`${p.id}-${p.variantId || 0}`}><td>{p.name}</td><td className="font-bold text-red-600">{p.stock}</td><td>{p.minStock}</td></tr>)}</tbody></table>
      )) : isLoading ? <Spinner /> : !moves?.length ? <Empty>Nessun movimento.</Empty> : (
        <div className="overflow-x-auto rounded-2xl border bg-white"><table className="table-dp"><thead><tr><th>Data</th><th>Prodotto</th><th>Tipo</th><th>Qtà</th><th>Riferimento</th></tr></thead>
          <tbody>{moves.map((m) => <tr key={m.id}><td>{fmtDateTime(m.createdAt)}</td><td>{m.product}</td><td>{m.kind}</td><td className={m.qty < 0 ? "text-red-600" : "text-green-700"}>{m.qty > 0 ? "+" : ""}{m.qty}</td><td>{m.reference}</td></tr>)}</tbody></table></div>
      )}
    </div>
  );
}

export function Suppliers() {
  return (
    <ResourceManager title="Fornitori" endpoint="/api/admin/suppliers" searchable defaults={{ active: true }}
      fields={[
        { name: "name", label: "Ragione sociale", required: true }, { name: "category", label: "Categoria", nullable: true }, { name: "contact", label: "Referente", nullable: true }, { name: "email", label: "Email", type: "email", nullable: true },
        { name: "phone", label: "Telefono", nullable: true }, { name: "vatNumber", label: "Partita IVA", nullable: true }, { name: "address", label: "Indirizzo", nullable: true },
        { name: "notes", label: "Note", type: "textarea", nullable: true }, { name: "active", label: "Attivo", type: "checkbox" },
      ]}
      columns={[{ key: "name", label: "Fornitore", render: (r) => <>{r.name}{r.category && <span className="block text-xs text-slate-500">{r.category}</span>}</> }, { key: "contact", label: "Referente" }, { key: "phone", label: "Telefono" }, { key: "email", label: "Email" }]}
    />
  );
}

export function Orders() {
  const qc = useQueryClient();
  const toast = useToast();
  const [status, setStatus] = useState("");
  const { data, isLoading } = useQuery<any[]>({ queryKey: ["admin-orders", status], queryFn: () => get(`/api/admin/orders${status ? `?status=${status}` : ""}`) });
  const setSt = async (id: number, s: string) => {
    if (s === "annullato" && !confirm("Annullare l'ordine? La merce torna a magazzino e i punti vengono stornati/restituiti. Eventuali rimborsi si registrano in Pagamenti.")) return;
    try { await patch(`/api/admin/orders/${id}`, { status: s }); toast("Stato aggiornato"); qc.invalidateQueries({ queryKey: ["admin-orders"] }); } catch (e: any) { toast(e.message, "err"); }
  };
  const [counter, setCounter] = useState(false);
  return (
    <div>
      <PageTitle title="Ordini" subtitle="Ordini online e vendite in negozio. Il magazzino si scarica quando l'ordine è pagato o preso in carico.">
        <button className="btn-primary btn-sm" onClick={() => setCounter(true)}><Plus size={14} /> Vendita in negozio</button>
      </PageTitle>
      {counter && <CounterSale onClose={() => setCounter(false)} />}
      <select className="input mb-4 w-56" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Tutti</option>{Object.entries(ORDER_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      {isLoading ? <Spinner /> : !data?.length ? <Empty>Nessun ordine.</Empty> : (
        <div className="space-y-3">{data.map((o) => (
          <div key={o.id} className="card">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div><p className="font-bold">{o.channel === "negozio" ? "Vendita in negozio" : "Ordine online"} #{o.id} · {fmtDateTime(o.createdAt)}</p><p className="text-sm text-slate-600">{o.customer}{o.phone ? ` · ${o.phone}` : ""}{o.email ? ` · ${o.email}` : ""}</p></div>
              <select className="input w-48" value={o.status} onChange={(e) => setSt(o.id, e.target.value)}>{Object.entries(ORDER_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            </div>
            <ul className="mt-2 text-sm">{o.items.map((i: any) => <li key={i.id}>{i.qty} × {i.name} – {euro(i.unitPriceCents * i.qty)}</li>)}</ul>
            <p className="mt-1 text-sm">{o.delivery === "ritiro" ? "Ritiro in negozio" : `Consegna: ${o.deliveryAddress}, ${o.deliveryCap} ${o.deliveryCity} (${o.deliveryZone}${o.deliveryEta ? `, ${o.deliveryEta}` : ""}) – ${euro(o.deliveryCents)}`}{o.promoCode && ` · codice ${o.promoCode} (−${euro(o.discountCents)})`}{o.pointsUsed > 0 && ` · ${o.pointsUsed} punti (−${euro(o.pointsDiscountCents)})`}{o.notes && ` · ${o.notes}`}</p>
            <p className="text-right text-lg font-bold">{euro(o.totalCents)} <span className={`text-sm ${o.paidCents >= o.totalCents ? "text-green-700" : "text-amber-600"}`}>{o.paidCents >= o.totalCents ? "pagato" : `pagato ${euro(o.paidCents)}`}</span></p>
          </div>
        ))}</div>
      )}
    </div>
  );
}

export function QuickBoarding({ date, time, onClose, onCreated }: { date: string; time: string; onClose: () => void; onCreated: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [search, setSearch] = useState("");
  const [customer, setCustomer] = useState<any>(null);
  const [form, setForm] = useState<any>({ dogId: "", startDate: date, endDate: "", checkInTime: time || "", checkOutTime: "", priceCents: null, needs: "", customerNotes: "", adminNotes: "", feedingNotes: "" });
  const [error, setError] = useState<unknown>(null);
  const { data: customers } = useQuery<any>({
    queryKey: ["boarding-customer-search", search],
    queryFn: () => get(`/api/admin/customers?q=${encodeURIComponent(search)}&pageSize=20`),
    enabled: search.trim().length >= 2,
  });
  const { data: dogs } = useQuery<any[]>({
    queryKey: ["boarding-customer-dogs", customer?.id],
    queryFn: () => get(`/api/admin/dogs?ownerId=${customer.id}`),
    enabled: !!customer?.id,
  });
  const save = async () => {
    setError(null);
    try {
      await post("/api/admin/boarding", { ...form, customerId: customer.id, dogId: Number(form.dogId), priceCents: form.priceCents });
      toast("Soggiorno inserito in agenda"); qc.invalidateQueries({ queryKey: ["admin-boarding"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] }); qc.invalidateQueries({ queryKey: ["agenda-boarding"] }); onCreated();
    } catch (e) { setError(e); }
  };
  return <Modal open onClose={onClose} title="Nuova pensione dall’agenda" wide>
    <div className="space-y-4">
      <p className="text-sm text-slate-600">L’inserimento è riservato ai clienti registrati. Il soggiorno viene creato come confermato; non vengono applicate tariffe automatiche.</p>
      {!customer ? <Field label="Cerca cliente registrato"><input className="input min-h-12" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Nome, cognome, email o telefono" />
        <div className="mt-2 max-h-48 space-y-1 overflow-auto">{customers?.rows?.map((item: any) => <button type="button" key={item.id} className="block min-h-11 w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-brand-sky" onClick={() => { setCustomer(item); setSearch(""); }}>{item.lastName} {item.firstName} · {item.phone || item.email}</button>)}</div>
      </Field> : <p className="rounded-xl bg-brand-sky p-3 text-sm">Cliente: <b>{customer.firstName} {customer.lastName}</b> <button className="ml-2 underline" onClick={() => { setCustomer(null); setForm({ ...form, dogId: "" }); }}>cambia</button></p>}
      {customer && <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Cane"><select className="input min-h-12" value={form.dogId} onChange={(e) => setForm({ ...form, dogId: e.target.value })}><option value="">Seleziona…</option>{dogs?.map((dog: any) => <option key={dog.id} value={dog.id}>{dog.name}</option>)}</select></Field>
        <Field label="Prezzo totale (facoltativo)"><MoneyInput value={form.priceCents} onChange={(value) => setForm({ ...form, priceCents: value })} /></Field>
        <Field label="Ingresso · data"><input type="date" className="input min-h-12" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></Field>
        <Field label="Ingresso · ora"><input type="time" className="input min-h-12" value={form.checkInTime} onChange={(e) => setForm({ ...form, checkInTime: e.target.value })} /></Field>
        <Field label="Uscita prevista · data"><input type="date" className="input min-h-12" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} /></Field>
        <Field label="Uscita prevista · ora"><input type="time" className="input min-h-12" value={form.checkOutTime} onChange={(e) => setForm({ ...form, checkOutTime: e.target.value })} /></Field>
        <Field label="Esigenze del cane" className="sm:col-span-2"><textarea className="input" value={form.needs} onChange={(e) => setForm({ ...form, needs: e.target.value })} /></Field>
        <Field label="Alimentazione e istruzioni" className="sm:col-span-2"><textarea className="input" value={form.feedingNotes} onChange={(e) => setForm({ ...form, feedingNotes: e.target.value })} /></Field>
        <Field label="Note interne" className="sm:col-span-2"><textarea className="input" value={form.adminNotes} onChange={(e) => setForm({ ...form, adminNotes: e.target.value })} /></Field>
        <Field label="Note da condividere nel profilo" className="sm:col-span-2"><textarea className="input" value={form.customerNotes} onChange={(e) => setForm({ ...form, customerNotes: e.target.value })} /></Field>
      </div>}
      <ErrorBox error={error} />
      <div className="flex justify-end gap-2"><button className="btn-ghost min-h-11" onClick={onClose}>Annulla</button><button className="btn-primary min-h-11" disabled={!customer || !form.dogId || !form.startDate || !form.endDate || !form.checkInTime || !form.checkOutTime} onClick={save}>Inserisci soggiorno</button></div>
    </div>
  </Modal>;
}

export function Boarding() {
  const qc = useQueryClient();
  const toast = useToast();
  const [status, setStatus] = useState("");
  const { data, isLoading } = useQuery<any[]>({ queryKey: ["admin-boarding", status], queryFn: () => get(`/api/admin/boarding${status ? `?status=${status}` : ""}`) });
  const [edit, setEdit] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [finishTarget, setFinishTarget] = useState<any>(null);
  const [collectTarget, setCollectTarget] = useState<any>(null);
  const act = async (action: string) => {
    setErr(null);
    try {
      await post(`/api/admin/boarding/${edit.id}/action`, { action, message: edit.message || null, priceCents: edit.priceCents, startDate: edit.newStart || undefined, endDate: edit.newEnd || undefined });
      toast("Richiesta aggiornata e cliente avvisato"); setEdit(null); qc.invalidateQueries({ queryKey: ["admin-boarding"] }); qc.invalidateQueries({ queryKey: ["dashboard"] });
    } catch (e) { setErr(e); }
  };
  const saveNotes = async () => {
    try {
      const body: any = { adminNotes: edit.adminNotes || null, priceCents: edit.priceCents, feedingNotes: edit.feedingNotes || null };
      if (edit.plannedCheckInDate && edit.plannedCheckInTime) Object.assign(body, { plannedCheckInDate: edit.plannedCheckInDate, plannedCheckInTime: edit.plannedCheckInTime });
      if (edit.plannedCheckOutDate && edit.plannedCheckOutTime) Object.assign(body, { plannedCheckOutDate: edit.plannedCheckOutDate, plannedCheckOutTime: edit.plannedCheckOutTime });
      await patch(`/api/admin/boarding/${edit.id}`, body); toast("Dati del soggiorno salvati"); qc.invalidateQueries({ queryKey: ["admin-boarding"] });
    } catch (e) { setErr(e); }
  };
  const open = !!edit && !["rifiutata", "annullata", "completata"].includes(edit.status);
  return (
    <div>
      <PageTitle title="Pensione casalinga" subtitle="Le richieste non vengono mai confermate in automatico" />
      <select className="input mb-4 w-56" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Tutte</option>{Object.entries(BOARDING_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      {isLoading ? <Spinner /> : !data?.length ? <Empty>Nessuna richiesta.</Empty> : (
        <div className="overflow-x-auto rounded-2xl border bg-white"><table className="table-dp"><thead><tr><th>Periodo</th><th>Ingresso / uscita</th><th>Cane</th><th>Cliente</th><th>Prezzo</th><th>Stato</th><th /></tr></thead>
          <tbody>{data.map((b) => <tr key={b.id}><td className="font-bold">{fmtDay(b.startDate)} → {fmtDay(b.endDate)}</td><td className="text-xs">Pianificati: {b.plannedCheckInAt ? fmtDateTime(b.plannedCheckInAt) : "—"}<br />{b.plannedCheckOutAt ? fmtDateTime(b.plannedCheckOutAt) : "—"}<br />Effettivi: {b.actualCheckInAt ? fmtDateTime(b.actualCheckInAt) : "—"} → {b.actualCheckOutAt ? fmtDateTime(b.actualCheckOutAt) : "—"}</td><td>{b.dogName} ({SIZE_LABELS[b.dogSize]})</td><td>{b.customer}<br /><span className="text-xs">{b.phone}</span></td><td>{euro(b.priceCents)}</td><td>{BOARDING_STATUS[b.status]}</td>
            <td><button className="btn-outline btn-sm" onClick={() => { setErr(null); setEdit({ ...b, message: "", plannedCheckInDate: b.plannedCheckInAt ? romeParts(b.plannedCheckInAt).day : "", plannedCheckInTime: b.plannedCheckInAt ? romeParts(b.plannedCheckInAt).time : "", plannedCheckOutDate: b.plannedCheckOutAt ? romeParts(b.plannedCheckOutAt).day : "", plannedCheckOutTime: b.plannedCheckOutAt ? romeParts(b.plannedCheckOutAt).time : "", feedingNotes: b.feedingNotes || "" }); }}>Gestisci</button></td></tr>)}</tbody></table></div>
      )}
      <Modal open={!!edit && !finishTarget && !collectTarget} onClose={() => setEdit(null)} title={`Pensione – ${edit?.dogName ?? ""}`} wide>
        {edit && <div className="space-y-3">
          <p className="text-sm"><b>{fmtDay(edit.startDate)} → {fmtDay(edit.endDate)}</b> · {BOARDING_STATUS[edit.status]} · ricevuta il {fmtDate(edit.createdAt)}</p>
          <p className="text-xs text-slate-600">Durata calendario: {Math.max(1, Math.floor((Date.parse(`${edit.endDate}T12:00:00Z`) - Date.parse(`${edit.startDate}T12:00:00Z`)) / 86_400_000) + 1)} giorni · Ingresso pianificato: {edit.plannedCheckInAt ? fmtDateTime(edit.plannedCheckInAt) : "da definire"} · uscita: {edit.plannedCheckOutAt ? fmtDateTime(edit.plannedCheckOutAt) : "da definire"}{edit.actualCheckInAt ? ` · ingresso effettivo ${fmtDateTime(edit.actualCheckInAt)}` : ""}{edit.actualCheckOutAt ? ` · uscita effettiva ${fmtDateTime(edit.actualCheckOutAt)}` : ""}</p>
          <p className="rounded-xl bg-slate-50 p-3 text-sm">Incassato: <b>{euro(edit.paidCents || 0)}</b> · Residuo: <b>{euro(edit.outstandingCents || 0)}</b></p>
          {["confermata", "in_corso", "completata"].includes(edit.status) && edit.outstandingCents > 0 && <button className="btn-primary min-h-11" onClick={() => setCollectTarget(edit)}>Incassa acconto o saldo</button>}
          {edit.needs && <p className="rounded-xl bg-brand-sky p-3 text-sm"><b>Esigenze:</b> {edit.needs}</p>}
          {edit.customerNotes && <p className="rounded-xl bg-slate-50 p-3 text-sm whitespace-pre-line"><b>Note cliente:</b> {edit.customerNotes}</p>}
          {edit.feedingNotes && <p className="rounded-xl bg-slate-50 p-3 text-sm whitespace-pre-line"><b>Alimentazione e istruzioni:</b> {edit.feedingNotes}</p>}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Prezzo"><MoneyInput value={edit.priceCents} onChange={(v) => setEdit({ ...edit, priceCents: v })} /></Field>
            <Field label="Note interne"><input className="input" value={edit.adminNotes || ""} onChange={(e) => setEdit({ ...edit, adminNotes: e.target.value })} /></Field>
            <Field label="Ingresso pianificato · data"><input type="date" className="input" value={edit.plannedCheckInDate} onChange={(e) => setEdit({ ...edit, plannedCheckInDate: e.target.value })} /></Field>
            <Field label="Ingresso pianificato · ora"><input type="time" className="input" value={edit.plannedCheckInTime} onChange={(e) => setEdit({ ...edit, plannedCheckInTime: e.target.value })} /></Field>
            <Field label="Uscita pianificata · data"><input type="date" className="input" value={edit.plannedCheckOutDate} onChange={(e) => setEdit({ ...edit, plannedCheckOutDate: e.target.value })} /></Field>
            <Field label="Uscita pianificata · ora"><input type="time" className="input" value={edit.plannedCheckOutTime} onChange={(e) => setEdit({ ...edit, plannedCheckOutTime: e.target.value })} /></Field>
            <Field label="Alimentazione e istruzioni" className="sm:col-span-2"><textarea className="input min-h-20" value={edit.feedingNotes} onChange={(e) => setEdit({ ...edit, feedingNotes: e.target.value })} /></Field>
          </div>
          <button className="btn-ghost btn-sm" onClick={saveNotes}>Salva prezzo e note</button>
          {open && <>
            <Field label="Messaggio al cliente (obbligatorio per chiedere informazioni)"><textarea className="input" value={edit.message} onChange={(e) => setEdit({ ...edit, message: e.target.value })} /></Field>
            {["richiesta", "info_richieste", "proposta"].includes(edit.status) && <div className="grid gap-2 sm:grid-cols-3 sm:items-end">
              <Field label="Nuove date: dal"><input type="date" className="input" value={edit.newStart || ""} onChange={(e) => setEdit({ ...edit, newStart: e.target.value })} /></Field>
              <Field label="al"><input type="date" className="input" value={edit.newEnd || ""} onChange={(e) => setEdit({ ...edit, newEnd: e.target.value })} /></Field>
              <button className="btn-outline" disabled={!edit.newStart || !edit.newEnd} onClick={() => act("proponi_date")}>Proponi nuove date</button>
            </div>}
            <ErrorBox error={err} />
            <div className="flex flex-wrap gap-2">
              {["richiesta", "info_richieste", "proposta"].includes(edit.status) && <button className="btn-primary" onClick={() => act("accetta")}>Accetta</button>}
              {["richiesta", "info_richieste", "proposta"].includes(edit.status) && <button className="btn-outline" onClick={() => act("chiedi_info")}>Chiedi informazioni</button>}
              {["richiesta", "info_richieste", "proposta"].includes(edit.status) && <button className="btn-danger" onClick={() => confirm("Rifiutare la richiesta?") && act("rifiuta")}>Rifiuta</button>}
              {edit.status === "confermata" && <button className="btn-navy" onClick={() => act("in_corso")}>Soggiorno iniziato</button>}
              {edit.status === "in_corso" && <button className="btn-navy" onClick={() => setFinishTarget(edit)}>Fine pensione · riepilogo e saldo</button>}
              {["confermata", "in_corso"].includes(edit.status) && <button className="btn-ghost text-red-600" onClick={() => confirm("Annullare?") && act("annulla")}>Annulla</button>}
            </div>
          </>}
          <details className="rounded-xl border p-3"><summary className="cursor-pointer font-bold">Storico ({edit.events?.length || 0})</summary>
            <ul className="mt-2 space-y-1 text-sm">{edit.events?.map((e: any) => <li key={e.id}><span className="text-slate-400">{fmtDateTime(e.createdAt)}</span> <b>{e.action.replaceAll("_", " ")}</b>{e.message && ` – ${e.message}`}</li>)}</ul></details>
        </div>}
      </Modal>
      {finishTarget && <BoardingFinishDialog boarding={finishTarget} onClose={() => setFinishTarget(null)} onDone={() => {
        setFinishTarget(null); setEdit(null); qc.invalidateQueries({ queryKey: ["admin-boarding"] }); qc.invalidateQueries({ queryKey: ["dashboard"] });
        qc.invalidateQueries({ queryKey: ["agenda-boarding"] }); qc.invalidateQueries({ queryKey: ["payments"] }); qc.invalidateQueries({ queryKey: ["stats"] });
      }} />}
      {collectTarget && <CollectPayment target={{ boardingId: collectTarget.id, label: `Pensione #${collectTarget.id} · ${collectTarget.dogName}`, remainingCents: collectTarget.outstandingCents }} onClose={() => setCollectTarget(null)} onDone={() => setEdit(null)} />}
    </div>
  );
}

function currentRomeTime() {
  return new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
}

function BoardingFinishDialog({ boarding, onClose, onDone }: { boarding: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [form, setForm] = useState<any>(() => ({
    checkoutDate: todayISO(), checkoutTime: currentRomeTime(), extras: [],
    amountCents: 0, method: "contanti", methodLabel: "", note: "", requestKey: crypto.randomUUID(),
  }));
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const settlement = useMemo(() => boardingSettlement(boarding.priceCents || 0, boarding.paidCents || 0,
    form.extras.map((x: any) => ({ priceCents: Math.max(0, Math.round(Number(x.priceCents) || 0)) })), 0), [boarding.priceCents, boarding.paidCents, form.extras]);
  const { extrasCents, totalCents, dueCents } = settlement;
  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      await post(`/api/admin/boarding/${boarding.id}/finish`, {
        checkoutDate: form.checkoutDate, checkoutTime: form.checkoutTime,
        extras: form.extras.filter((x: any) => x.name.trim()).map((x: any) => ({ name: x.name.trim(), priceCents: Number(x.priceCents) || 0 })),
        amountCents: Number(form.amountCents) || 0, method: form.method, methodLabel: form.method === "altro" ? form.methodLabel || null : null,
        note: form.note || null, requestKey: form.requestKey,
      });
      toast("Pensione conclusa e riepilogo registrato"); onDone();
    } catch (e) { setErr(e); }
    finally { setBusy(false); }
  };
  return <Modal open onClose={onClose} title={`Fine pensione · ${boarding.dogName}`} wide>
    <div className="space-y-4">
      <p className="text-sm text-slate-600">Registra l’uscita effettiva, gli eventuali extra e l’incasso. Totale e pagamento vengono salvati insieme una sola volta.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Data uscita effettiva"><input type="date" className="input" value={form.checkoutDate} onChange={(e) => setForm({ ...form, checkoutDate: e.target.value })} /></Field>
        <Field label="Ora uscita effettiva"><input type="time" className="input" value={form.checkoutTime} onChange={(e) => setForm({ ...form, checkoutTime: e.target.value })} /></Field>
      </div>
      <div className="space-y-2 rounded-xl border border-slate-200 p-3">
        <div className="flex items-center justify-between gap-2"><h3 className="font-bold">Extra applicati</h3><button className="btn-outline btn-sm" onClick={() => setForm({ ...form, extras: [...form.extras, { name: "", priceCents: 0 }] })}>Aggiungi extra</button></div>
        {!form.extras.length && <p className="text-sm text-slate-500">Nessun extra. Inserisci solo prestazioni effettivamente svolte e il relativo importo approvato.</p>}
        {form.extras.map((item: any, index: number) => <div key={index} className="grid gap-2 sm:grid-cols-[1fr_180px_auto]">
          <Field label={`Descrizione extra ${index + 1}`}><input className="input" value={item.name} onChange={(e) => setForm({ ...form, extras: form.extras.map((x: any, i: number) => i === index ? { ...x, name: e.target.value } : x) })} /></Field>
          <Field label="Importo"><MoneyInput value={item.priceCents} onChange={(v) => setForm({ ...form, extras: form.extras.map((x: any, i: number) => i === index ? { ...x, priceCents: v || 0 } : x) })} /></Field>
          <button className="btn-ghost self-end text-red-700" aria-label="Rimuovi extra" onClick={() => setForm({ ...form, extras: form.extras.filter((_: any, i: number) => i !== index) })}>Rimuovi</button>
        </div>)}
      </div>
      <dl className="grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-3 text-sm sm:grid-cols-4">
        <div><dt className="text-slate-500">Prezzo iniziale</dt><dd className="font-bold">{euro(boarding.priceCents || 0)}</dd></div>
        <div><dt className="text-slate-500">Extra</dt><dd className="font-bold">{euro(extrasCents)}</dd></div>
        <div><dt className="text-slate-500">Totale finale</dt><dd className="font-bold">{euro(totalCents)}</dd></div>
        <div><dt className="text-slate-500">Già incassato</dt><dd className="font-bold">{euro(boarding.paidCents || 0)}</dd></div>
      </dl>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Incasso registrato"><MoneyInput value={form.amountCents} onChange={(v) => setForm({ ...form, amountCents: v || 0 })} /></Field>
        <Field label="Metodo"><select className="input" value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}>{Object.entries(PAYMENT_METHODS).filter(([key]) => key !== "online").map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field>
        {form.method === "altro" && <Field label="Specifica metodo"><input className="input" value={form.methodLabel} onChange={(e) => setForm({ ...form, methodLabel: e.target.value })} /></Field>}
        <Field label="Nota per lo storico" className="sm:col-span-3"><textarea className="input" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
      </div>
      <p className="text-sm">Residuo dopo questo incasso: <b>{euro(Math.max(0, dueCents - (Number(form.amountCents) || 0)))}</b>{Number(form.amountCents) > dueCents && <span className="block text-red-700">L’incasso supera il residuo dovuto.</span>}{form.method.startsWith("bonifico") && Number(form.amountCents) > 0 && <span className="block text-amber-800">Il bonifico resta in attesa di verifica e non viene conteggiato come incassato.</span>}</p>
      <ErrorBox error={err} />
      <div className="flex justify-end gap-2"><button className="btn-ghost min-h-11" onClick={onClose} disabled={busy}>Annulla</button><button className="btn-primary min-h-11" disabled={busy || !form.checkoutDate || !form.checkoutTime || Number(form.amountCents) > dueCents || (Number(form.amountCents) > 0 && !form.method)} onClick={submit}>{busy ? "Salvataggio…" : "Concludi soggiorno"}</button></div>
    </div>
  </Modal>;
}

/** Vendita al banco: scarico magazzino, incasso, punti al cliente. */
export function CounterSale({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [q, setQ] = useState("");
  const [cq, setCq] = useState("");
  const [serviceQ, setServiceQ] = useState("");
  const { data: prods } = useQuery<any>({ queryKey: ["cs-prod", q], queryFn: () => get(`/api/admin/products?q=${encodeURIComponent(q)}&pageSize=15&active=true`), enabled: q.length >= 2 });
  const { data: custs } = useQuery<any>({ queryKey: ["cs-cust", cq], queryFn: () => get(`/api/admin/customers?q=${encodeURIComponent(cq)}&pageSize=8`).catch(() => ({ rows: [] })), enabled: cq.length >= 2 });
  const { data: servicesList } = useQuery<any[]>({ queryKey: ["cs-services"], queryFn: () => get("/api/admin/services") });
  const { data: settings } = useQuery<any>({ queryKey: ["admin-settings"], queryFn: () => get("/api/admin/settings") });
  const [cust, setCust] = useState<any>(null);
  const [lines, setLines] = useState<any[]>([]);
  const [pick, setPick] = useState<any>(null);
  const { data: vars } = useQuery<any[]>({ queryKey: ["variants", pick?.id], queryFn: () => get(`/api/admin/products/${pick.id}/variants`), enabled: !!pick });
  const [method, setMethod] = useState("contanti");
  const [promo, setPromo] = useState("");
  const [points, setPoints] = useState(0);
  const [err, setErr] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [requestKey] = useState(() => crypto.randomUUID());
  const categories: string[] = settings?.payments?.revenueCategories || ["Toelettatura servita", "Self-service", "Pensione", "Shop", "Altro"];
  const addLine = (p: any, v: any | null) => {
    setLines((old) => [...old, { itemType: "product", productId: p.id, variantId: v?.id ?? null, serviceId: null, name: v ? `${p.name} – ${v.name}` : p.name, qty: 1, unit: v?.priceCents ?? p.salePriceCents ?? p.priceCents, discount: 0, category: categories.includes("Shop") ? "Shop" : "Altro" }]);
    setPick(null); setQ("");
  };
  const addService = (service: any) => {
    setLines((old) => [...old, { itemType: "service", productId: null, variantId: null, serviceId: service.id, name: service.name, qty: 1, unit: service.priceCents ?? 0, discount: 0, category: categories.includes("Toelettatura servita") ? "Toelettatura servita" : "Altro" }]);
    setServiceQ("");
  };
  const setLine = (index: number, key: string, value: any) => setLines((old) => old.map((line, i) => i === index ? { ...line, [key]: value } : line));
  const gross = lines.reduce((sum, line) => sum + line.qty * line.unit, 0);
  const discounts = lines.reduce((sum, line) => sum + line.discount, 0);
  const total = Math.max(0, gross - discounts);
  const submit = async () => {
    setErr(null);
    setSaving(true);
    try {
      const o = await post("/api/admin/orders/counter-sale", {
        customerId: cust?.id ?? null, requestKey,
        lines: lines.map((line) => ({
          itemType: line.itemType, productId: line.productId, variantId: line.variantId, serviceId: line.serviceId,
          qty: line.qty, unitPriceCents: line.unit, lineDiscountCents: line.discount, category: line.category,
        })),
        method, promoCode: promo || null, pointsToUse: method === "bonifico" ? 0 : points,
      });
      toast(o.paymentPending ? `Vendita #${o.id} in attesa di conferma del bonifico` : `Vendita #${o.id} registrata`);
      qc.invalidateQueries(); onClose();
    } catch (e) { setErr(e); setSaving(false); }
  };
  return (
    <Modal open onClose={onClose} title="Vendita in negozio" wide>
      <div className="space-y-3">
        <Field label="Cliente (facoltativo, per i punti Fidelity)">
          {cust ? <p className="py-2 text-sm font-bold">{cust.firstName} {cust.lastName} <button className="ml-2 text-brand-blue underline" onClick={() => setCust(null)}>cambia</button></p> : <>
            <input className="input" placeholder="Cerca cliente" value={cq} onChange={(e) => setCq(e.target.value)} />
            {custs?.rows?.map((c: any) => <button key={c.id} className="block w-full px-3 py-1 text-left text-sm hover:bg-brand-sky" onClick={() => setCust(c)}>{c.lastName} {c.firstName} · {c.phone}</button>)}</>}
        </Field>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Aggiungi prodotto">
            <input className="input" placeholder="Nome, codice o codice a barre" value={q} onChange={(e) => setQ(e.target.value)} />
            {!pick && prods?.rows?.map((p: any) => <button key={p.id} className="block w-full px-3 py-2 text-left text-sm hover:bg-brand-sky" onClick={() => setPick(p)}>{p.name} · {euro(p.salePriceCents ?? p.priceCents)} · giac. {p.stock}</button>)}
            {pick && (vars?.length ? <div className="mt-1 space-y-1">{vars.filter((v) => v.active).map((v) => <button key={v.id} className="block w-full rounded-lg border px-3 py-2 text-left text-sm" onClick={() => addLine(pick, v)}>{pick.name} – {v.name} · {euro(v.priceCents ?? pick.salePriceCents ?? pick.priceCents)} · giac. {v.stock}</button>)}</div>
              : vars && <button className="btn-outline btn-sm mt-1" onClick={() => addLine(pick, null)}>Aggiungi {pick.name}</button>)}
          </Field>
          <Field label="Aggiungi prestazione attiva">
            <input className="input" placeholder="Cerca nel catalogo prestazioni" value={serviceQ} onChange={(e) => setServiceQ(e.target.value)} />
            {serviceQ.length >= 2 && (servicesList || []).filter((service) => service.active && service.name.toLocaleLowerCase("it").includes(serviceQ.toLocaleLowerCase("it"))).slice(0, 8).map((service) => (
              <button key={service.id} className="block w-full px-3 py-2 text-left text-sm hover:bg-brand-sky" onClick={() => addService(service)}>
                {service.name} · {service.priceCents == null ? "prezzo da inserire" : euro(service.priceCents)}
              </button>
            ))}
          </Field>
        </div>
        {lines.length > 0 && <div className="space-y-2">
          {lines.map((line, i) => <div key={`${line.itemType}-${line.productId || line.serviceId}-${i}`} className="grid gap-2 rounded-xl border p-3 sm:grid-cols-6 sm:items-end">
            <div className="min-w-0 sm:col-span-6"><p className="break-words font-bold">{line.name}</p><p className="text-xs text-slate-500">{line.itemType === "service" ? "Prestazione" : "Prodotto"}</p></div>
            <Field label="Quantità" className="min-w-0 sm:col-span-2"><input type="number" min={1} max={500} className="input" value={line.qty} onChange={(e) => setLine(i, "qty", Math.max(1, Number(e.target.value) || 1))} /></Field>
            <Field label="Prezzo unitario (€)" className="min-w-0 sm:col-span-2"><MoneyInput value={line.unit} onChange={(value) => setLine(i, "unit", value ?? 0)} /></Field>
            <Field label="Sconto riga (€)" className="min-w-0 sm:col-span-2"><MoneyInput value={line.discount} onChange={(value) => setLine(i, "discount", value ?? 0)} /></Field>
            <div className="flex items-center justify-between gap-2 sm:col-span-6"><p className="font-bold">{euro(Math.max(0, line.qty * line.unit - line.discount))}</p><button className="btn-ghost btn-sm text-red-600" aria-label={`Rimuovi ${line.name}`} onClick={() => setLines(lines.filter((_, j) => j !== i))}>Rimuovi</button></div>
            <Field label="Categoria economica" className="sm:col-span-6"><select className="input" value={line.category} onChange={(e) => setLine(i, "category", e.target.value)}>{categories.map((category) => <option key={category} value={category}>{category}</option>)}</select></Field>
          </div>)}
        </div>}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Metodo di pagamento"><select className="input" value={method} onChange={(e) => setMethod(e.target.value)}>{Object.entries(PAYMENT_METHODS).filter(([k]) => k !== "online").map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field label="Codice sconto"><input className="input" value={promo} onChange={(e) => setPromo(e.target.value.toUpperCase())} /></Field>
          {cust && method !== "bonifico" && <Field label="Punti da usare"><input type="number" min={0} className="input" value={points} onChange={(e) => setPoints(Math.max(0, Number(e.target.value) || 0))} /></Field>}
        </div>
        {method === "bonifico" && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Il bonifico resta in attesa di verifica. Non viene registrato come incassato e il magazzino non viene scaricato finché l’Admin non lo conferma.</p>}
        <p className="text-right text-lg font-bold">Totale righe {euro(total)}</p>
        {(promo || points > 0) && <p className="text-right text-xs text-slate-500">Codice sconto e punti vengono verificati e applicati al salvataggio, soltanto sulla parte prodotto.</p>}
        <ErrorBox error={err} />
        <button className="btn-primary" disabled={!lines.length || saving} onClick={submit}>{saving ? "Salvataggio…" : method === "bonifico" ? "Registra vendita in attesa di bonifico" : "Registra vendita e incasso"}</button>
      </div>
    </Modal>
  );
}
