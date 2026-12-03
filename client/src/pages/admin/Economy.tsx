import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Plus, Save, TrendingDown, TrendingUp, Wallet, Paperclip, Trash2, ExternalLink, Search } from "lucide-react";
import { ErrorBox, Field, PageTitle, Spinner, Tabs, useToast } from "@/components/ui";
import { api, del, get, patch, post, put } from "@/lib/api";
import { euro } from "@shared/constants";

type Range = "today" | "week" | "month" | "quarter" | "half" | "year" | "5years" | "custom";
const dayInRome = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const moveDay = (day: string, amount: number) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + amount);
  return d.toISOString().slice(0, 10);
};
const monthStart = (day: string) => `${day.slice(0, 7)}-01`;
function datesFor(range: Range, today = dayInRome()) {
  const d = new Date(`${today}T12:00:00Z`);
  const month = d.getUTCMonth();
  switch (range) {
    case "today": return { from: today, to: today };
    case "week": return { from: moveDay(today, -((d.getUTCDay() + 6) % 7)), to: today };
    case "month": return { from: monthStart(today), to: today };
    case "quarter": return { from: `${d.getUTCFullYear()}-${String(Math.floor(month / 3) * 3 + 1).padStart(2, "0")}-01`, to: today };
    case "half": return { from: `${d.getUTCFullYear()}-${month < 6 ? "01" : "07"}-01`, to: today };
    case "year": return { from: `${d.getUTCFullYear()}-01-01`, to: today };
    case "5years": { const start = new Date(`${today}T12:00:00Z`); start.setUTCFullYear(start.getUTCFullYear() - 5); return { from: start.toISOString().slice(0, 10), to: today }; }
    default: return { from: monthStart(today), to: today };
  }
}
const euroInput = (value: string) => Math.round((Number(value.replace(",", ".")) || 0) * 100);
const numberInput = (cents?: number | null) => cents == null ? "" : (cents / 100).toFixed(2);
const rangeLabels: Record<Range, string> = {
  today: "Oggi", week: "Settimana", month: "Mese", quarter: "Trimestre",
  half: "Semestre", year: "Anno", "5years": "Ultimi 5 anni", custom: "Personalizzato",
};

function SummaryCard({ title, value, hint, icon: Icon, positive }: { title: string; value: string; hint?: string; icon: any; positive?: boolean }) {
  return <div className="card min-w-0">
    <div className="flex items-start justify-between gap-3"><div className="min-w-0">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</p>
      <p className="mt-2 break-words text-xl font-extrabold text-brand-navy sm:text-2xl">{value}</p>
    </div><span className={`rounded-xl p-2 ${positive ? "bg-emerald-50 text-emerald-700" : "bg-sky-50 text-brand-blue"}`}><Icon size={20} /></span></div>
    {hint && <p className="mt-2 text-xs text-slate-500">{hint}</p>}
  </div>;
}

function ExpenseForm({ suppliers, operators, onSaved }: { suppliers: any[]; operators: any[]; onSaved: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [form, setForm] = useState<any>({ requestKey: crypto.randomUUID(), description: "", category: "", amount: "", expenseDate: dayInRome(), dueDate: "", status: "da_pagare", paidAt: dayInRome(), paymentMethod: "", supplierId: "", operatorId: "", documentNumber: "", notes: "" });
  const [attachment, setAttachment] = useState<File | null>(null);
  const set = (key: string, value: string) => setForm((old: any) => ({ ...old, [key]: value }));
  const save = async (event: React.FormEvent) => {
    event.preventDefault(); setError(null); setBusy(true);
    try {
      const created = await post("/api/admin/expenses", {
        requestKey: form.requestKey, description: form.description, category: form.category,
        amountCents: euroInput(form.amount), expenseDate: form.expenseDate, dueDate: form.dueDate || null,
        status: form.status, paidAt: form.status === "pagata" ? form.paidAt : null,
        paymentMethod: form.status === "pagata" ? form.paymentMethod : null,
        supplierId: form.supplierId ? Number(form.supplierId) : null,
        operatorId: form.operatorId ? Number(form.operatorId) : null,
        documentNumber: form.documentNumber || null, notes: form.notes || null,
      });
      if (attachment) {
        const fd = new FormData(); fd.append("file", attachment);
        try { await api(`/api/admin/expenses/${created.expense.id}/attachment`, { form: fd }); }
        catch { toast("Spesa registrata, ma non è stato possibile caricare l’allegato. Puoi riprovare dall’elenco.", "err"); }
      }
      toast("Spesa registrata"); setAttachment(null); setForm({ requestKey: crypto.randomUUID(), description: "", category: "", amount: "", expenseDate: dayInRome(), dueDate: "", status: "da_pagare", paidAt: dayInRome(), paymentMethod: "", supplierId: "", operatorId: "", documentNumber: "", notes: "" }); onSaved();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  return <form onSubmit={save} className="card space-y-3">
    <h2 className="font-bold text-brand-navy">Registra una spesa effettiva</h2>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <Field label="Descrizione *"><input className="input" required maxLength={240} value={form.description} onChange={(e) => set("description", e.target.value)} /></Field>
      <Field label="Categoria *"><input className="input" required maxLength={80} placeholder="Es. utenze, materiale" value={form.category} onChange={(e) => set("category", e.target.value)} /></Field>
      <Field label="Importo sostenuto *"><input className="input" required type="number" min="0.01" step="0.01" inputMode="decimal" value={form.amount} onChange={(e) => set("amount", e.target.value)} /></Field>
      <Field label="Data spesa *"><input className="input" required type="date" value={form.expenseDate} onChange={(e) => set("expenseDate", e.target.value)} /></Field>
      <Field label="Scadenza"><input className="input" type="date" value={form.dueDate} onChange={(e) => set("dueDate", e.target.value)} /></Field>
      <Field label="Stato"><select className="input" value={form.status} onChange={(e) => set("status", e.target.value)}><option value="da_pagare">Da pagare</option><option value="pagata">Già pagata</option></select></Field>
      {form.status === "pagata" && <>
        <Field label="Data pagamento *"><input className="input" required type="date" value={form.paidAt} onChange={(e) => set("paidAt", e.target.value)} /></Field>
        <Field label="Metodo pagamento *"><select className="input" required value={form.paymentMethod} onChange={(e) => set("paymentMethod", e.target.value)}><option value="">Seleziona</option>{["contanti", "pos", "bonifico", "bonifico_istantaneo", "satispay", "online", "altro"].map((x) => <option key={x} value={x}>{x.replaceAll("_", " ")}</option>)}</select></Field>
      </>}
      <Field label="Fornitore"><select className="input" value={form.supplierId} onChange={(e) => set("supplierId", e.target.value)}><option value="">Nessuno</option>{suppliers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
      <Field label="Operatore collegato"><select className="input" value={form.operatorId} onChange={(e) => set("operatorId", e.target.value)}><option value="">Nessuno</option>{operators.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
      <Field label="Riferimento documento"><input className="input" value={form.documentNumber} onChange={(e) => set("documentNumber", e.target.value)} /></Field>
      <Field label="Allegato (facoltativo)" hint="PDF o foto, massimo 5 MB"><input className="input min-h-11" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setAttachment(e.target.files?.[0] || null)} /></Field>
      <Field label="Note" className="sm:col-span-2 lg:col-span-3"><textarea className="input min-h-20" value={form.notes} onChange={(e) => set("notes", e.target.value)} /></Field>
    </div>
    <ErrorBox error={error} /><button disabled={busy} className="btn-primary min-h-11"><Plus size={15} />{busy ? "Salvo…" : "Registra spesa"}</button>
  </form>;
}

function ExpenseAttachment({ expense, onChanged }: { expense: any; onChanged: () => void }) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const upload = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    try { const fd = new FormData(); fd.append("file", file); await api(`/api/admin/expenses/${expense.id}/attachment`, { form: fd }); toast("Allegato salvato"); onChanged(); }
    catch (e: any) { toast(e.message || "Allegato non salvato", "err"); }
    finally { setBusy(false); if (input.current) input.current.value = ""; }
  };
  const remove = async () => {
    if (!confirm("Rimuovere definitivamente l’allegato?")) return;
    setBusy(true);
    try { await del(`/api/admin/expenses/${expense.id}/attachment`); toast("Allegato rimosso"); onChanged(); }
    catch (e: any) { toast(e.message || "Allegato non rimosso", "err"); }
    finally { setBusy(false); }
  };
  return <div className="flex flex-wrap gap-1">
    <input ref={input} className="hidden" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => void upload(e.target.files?.[0])} />
    <button type="button" disabled={busy} className="btn-ghost btn-sm min-h-11" onClick={() => input.current?.click()} title={expense.hasAttachment ? "Sostituisci allegato" : "Allega documento"}><Paperclip size={14} />{expense.hasAttachment ? "Allegato" : "Allega"}</button>
    {expense.hasAttachment && <><a className="btn-ghost btn-sm min-h-11" href={`/api/admin/expenses/${expense.id}/attachment`} title="Scarica documento"><ExternalLink size={14} /> Apri</a><button type="button" disabled={busy} className="btn-ghost btn-sm min-h-11 text-red-700" onClick={() => void remove()} title="Rimuovi allegato"><Trash2 size={14} /></button></>}
  </div>;
}

function RecurringExpenseForm({ suppliers, operators, onSaved }: { suppliers: any[]; operators: any[]; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [form, setForm] = useState<any>({ description: "", category: "", amount: "", frequency: "mensile", monthOfYear: "", dayOfMonth: "1", startDate: dayInRome(), endDate: "", supplierId: "", operatorId: "", notes: "" });
  const set = (key: string, value: string) => setForm((old: any) => ({ ...old, [key]: value }));
  const save = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true); setError(null);
    try {
      await post("/api/admin/expense-recurring", {
        description: form.description, category: form.category, amountCents: euroInput(form.amount),
        frequency: form.frequency, monthOfYear: form.frequency === "annuale" ? Number(form.monthOfYear) : null,
        dayOfMonth: Number(form.dayOfMonth), startDate: form.startDate, endDate: form.endDate || null,
        supplierId: form.supplierId ? Number(form.supplierId) : null, operatorId: form.operatorId ? Number(form.operatorId) : null,
        notes: form.notes || null,
      });
      setForm({ description: "", category: "", amount: "", frequency: "mensile", monthOfYear: "", dayOfMonth: "1", startDate: dayInRome(), endDate: "", supplierId: "", operatorId: "", notes: "" });
      onSaved();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  return <form onSubmit={save} className="card space-y-3">
    <h3 className="font-bold text-brand-navy">Imposta un costo ricorrente</h3>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <Field label="Descrizione *"><input className="input" required maxLength={240} value={form.description} onChange={(e) => set("description", e.target.value)} placeholder="Es. Affitto" /></Field>
      <Field label="Categoria *"><input className="input" required maxLength={80} value={form.category} onChange={(e) => set("category", e.target.value)} placeholder="Es. Affitto e utenze" /></Field>
      <Field label="Importo *"><input className="input" required type="number" min="0.01" step="0.01" value={form.amount} onChange={(e) => set("amount", e.target.value)} /></Field>
      <Field label="Frequenza"><select className="input" value={form.frequency} onChange={(e) => set("frequency", e.target.value)}><option value="mensile">Mensile</option><option value="annuale">Annuale</option></select></Field>
      {form.frequency === "annuale" && <Field label="Mese"><select required className="input" value={form.monthOfYear} onChange={(e) => set("monthOfYear", e.target.value)}><option value="">Seleziona</option>{["Gennaio", "Febbraio", "Marzo", "Aprile", "Maggio", "Giugno", "Luglio", "Agosto", "Settembre", "Ottobre", "Novembre", "Dicembre"].map((name, i) => <option key={name} value={i + 1}>{name}</option>)}</select></Field>}
      <Field label="Giorno del mese"><input className="input" type="number" min="1" max="31" value={form.dayOfMonth} onChange={(e) => set("dayOfMonth", e.target.value)} /></Field>
      <Field label="Valida dal"><input className="input" type="date" required value={form.startDate} onChange={(e) => set("startDate", e.target.value)} /></Field>
      <Field label="Fino al (facoltativo)"><input className="input" type="date" value={form.endDate} onChange={(e) => set("endDate", e.target.value)} /></Field>
      <Field label="Fornitore"><select className="input" value={form.supplierId} onChange={(e) => set("supplierId", e.target.value)}><option value="">Nessuno</option>{suppliers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
      <Field label="Operatore"><select className="input" value={form.operatorId} onChange={(e) => set("operatorId", e.target.value)}><option value="">Nessuno</option>{operators.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
      <Field label="Note" className="sm:col-span-2"><input className="input" maxLength={4000} value={form.notes} onChange={(e) => set("notes", e.target.value)} /></Field>
    </div>
    <ErrorBox error={error} /><button disabled={busy} className="btn-outline min-h-11"><Plus size={14} /> {busy ? "Salvo…" : "Salva ricorrenza"}</button>
  </form>;
}

function PurchaseForm({ suppliers, products, onSaved }: { suppliers: any[]; products: any[]; onSaved: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [form, setForm] = useState<any>({ requestKey: crypto.randomUUID(), supplierId: "", expenseDate: dayInRome(), dueDate: "", status: "da_pagare", paidAt: dayInRome(), paymentMethod: "", documentNumber: "", description: "", freight: "0", notes: "" });
  const [items, setItems] = useState<any[]>([{ productId: "", variantId: "", quantity: "1", unitCost: "", variants: [] }]);
  const [attachment, setAttachment] = useState<File | null>(null);
  const subtotal = items.reduce((sum, item) => sum + Math.max(0, Number(item.quantity) || 0) * euroInput(item.unitCost), 0);
  const set = (key: string, value: string) => setForm((old: any) => ({ ...old, [key]: value }));
  const chooseProduct = async (index: number, productId: string) => {
    const variants = productId ? await get(`/api/admin/products/${productId}/variants`) : [];
    setItems((old) => old.map((item, i) => i !== index ? item : {
      ...item, productId, variantId: "", variants,
      unitCost: numberInput(products.find((p) => String(p.id) === productId)?.costCents),
    }));
  };
  const chooseVariant = (index: number, variantId: string) => setItems((old) => old.map((item, i) => {
    if (i !== index) return item;
    const selected = item.variants.find((v: any) => String(v.id) === variantId);
    const productCost = products.find((p) => String(p.id) === String(item.productId))?.costCents;
    return { ...item, variantId, unitCost: numberInput(selected?.costCents ?? productCost) };
  }));
  const updateItem = (index: number, key: string, value: string) => setItems((old) => old.map((item, i) => i === index ? { ...item, [key]: value } : item));
  const save = async (event: React.FormEvent) => {
    event.preventDefault(); setError(null); setBusy(true);
    try {
      const created = await post("/api/admin/purchases", {
        requestKey: form.requestKey, supplierId: Number(form.supplierId), expenseDate: form.expenseDate,
        dueDate: form.dueDate || null, status: form.status, paidAt: form.status === "pagata" ? form.paidAt : null,
        paymentMethod: form.status === "pagata" ? form.paymentMethod : null, documentNumber: form.documentNumber || null,
        description: form.description, freightCents: euroInput(form.freight), notes: form.notes || null,
        items: items.map((item) => ({ productId: Number(item.productId), variantId: item.variantId ? Number(item.variantId) : null, quantity: Number(item.quantity), unitCostCents: euroInput(item.unitCost) })),
      });
      if (attachment) {
        const fd = new FormData(); fd.append("file", attachment);
        try { await api(`/api/admin/expenses/${created.expense.id}/attachment`, { form: fd }); }
        catch { toast("Acquisto registrato, ma l’allegato non è stato caricato. Puoi riprovare dall’elenco.", "err"); }
      }
      toast("Acquisto registrato e carico magazzino collegato");
      setAttachment(null); setForm({ requestKey: crypto.randomUUID(), supplierId: "", expenseDate: dayInRome(), dueDate: "", status: "da_pagare", paidAt: dayInRome(), paymentMethod: "", documentNumber: "", description: "", freight: "0", notes: "" });
      setItems([{ productId: "", variantId: "", quantity: "1", unitCost: "", variants: [] }]); onSaved();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  return <form onSubmit={save} className="card space-y-3">
    <h2 className="font-bold text-brand-navy">Registra acquisto da fornitore</h2>
    <p className="text-sm text-slate-600">Documento, spesa e carico delle quantità vengono salvati insieme. Il costo unitario e il nome del prodotto restano conservati nello storico dell’acquisto.</p>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <Field label="Fornitore *"><select required className="input" value={form.supplierId} onChange={(e) => set("supplierId", e.target.value)}><option value="">Seleziona</option>{suppliers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
      <Field label="Descrizione documento *"><input required className="input" value={form.description} onChange={(e) => set("description", e.target.value)} placeholder="Fattura, ricevuta o ordine" /></Field>
      <Field label="Numero documento"><input className="input" value={form.documentNumber} onChange={(e) => set("documentNumber", e.target.value)} /></Field>
      <Field label="Data documento *"><input required className="input" type="date" value={form.expenseDate} onChange={(e) => set("expenseDate", e.target.value)} /></Field>
      <Field label="Scadenza"><input className="input" type="date" value={form.dueDate} onChange={(e) => set("dueDate", e.target.value)} /></Field>
      <Field label="Stato"><select className="input" value={form.status} onChange={(e) => set("status", e.target.value)}><option value="da_pagare">Da pagare</option><option value="pagata">Già pagata</option></select></Field>
      {form.status === "pagata" && <>
        <Field label="Data pagamento *"><input required className="input" type="date" value={form.paidAt} onChange={(e) => set("paidAt", e.target.value)} /></Field>
        <Field label="Metodo pagamento *"><select required className="input" value={form.paymentMethod} onChange={(e) => set("paymentMethod", e.target.value)}><option value="">Seleziona</option>{["contanti", "pos", "bonifico", "bonifico_istantaneo", "satispay", "online", "altro"].map((x) => <option key={x} value={x}>{x.replaceAll("_", " ")}</option>)}</select></Field>
      </>}
    </div>
    <div className="space-y-2">
      <h3 className="text-sm font-bold">Merce e quantità</h3>
      {items.map((item, index) => <div key={index} className="grid gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-2 lg:grid-cols-[2fr_1.5fr_0.8fr_1fr_auto]">
        <select required aria-label="Prodotto" className="input" value={item.productId} onChange={(e) => void chooseProduct(index, e.target.value)}><option value="">Prodotto</option>{products.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        {item.variants.length > 0 ? <select aria-label="Variante" className="input" value={item.variantId} onChange={(e) => chooseVariant(index, e.target.value)}><option value="">Prodotto senza variante</option>{item.variants.map((v: any) => <option key={v.id} value={v.id}>{v.name}</option>)}</select> : <span className="self-center text-xs text-slate-500">Nessuna variante</span>}
        <input aria-label="Quantità" className="input" type="number" min="1" step="1" required value={item.quantity} onChange={(e) => updateItem(index, "quantity", e.target.value)} />
        <input aria-label="Costo unitario euro" className="input" type="number" min="0" step="0.01" required placeholder="Costo unitario €" value={item.unitCost} onChange={(e) => updateItem(index, "unitCost", e.target.value)} />
        {items.length > 1 && <button type="button" className="btn-outline min-h-11" onClick={() => setItems((old) => old.filter((_, i) => i !== index))}>Rimuovi</button>}
      </div>)}
      <button type="button" className="btn-outline min-h-11" onClick={() => setItems((old) => [...old, { productId: "", variantId: "", quantity: "1", unitCost: "", variants: [] }])}><Plus size={14} /> Aggiungi riga</button>
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Trasporto/altri costi documento"><input className="input" type="number" min="0" step="0.01" value={form.freight} onChange={(e) => set("freight", e.target.value)} /></Field>
      <Field label="Note"><input className="input" value={form.notes} onChange={(e) => set("notes", e.target.value)} /></Field>
      <Field label="Allegato documento (facoltativo)" hint="PDF o foto, massimo 5 MB"><input className="input min-h-11" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setAttachment(e.target.files?.[0] || null)} /></Field>
    </div>
    <div className="rounded-xl bg-brand-sky p-3 text-sm"><b>Totale:</b> {euro(subtotal + euroInput(form.freight))}</div>
    <ErrorBox error={error} /><button disabled={busy || !items.length} className="btn-primary min-h-11"><Plus size={15} />{busy ? "Salvo…" : "Registra documento e carica magazzino"}</button>
  </form>;
}

function OperatorCostCard({ row, services, onSaved }: { row: any; services: any[]; onSaved: () => void }) {
  const toast = useToast();
  const [form, setForm] = useState<any>({ ...row.profile, serviceRates: row.profile.serviceRates || {} });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const update = (key: string, value: any) => setForm((old: any) => ({ ...old, [key]: value }));
  const save = async () => {
    setSaving(true); setError(null);
    try {
      await put(`/api/admin/operator-cost-profiles/${row.id}`, {
        mode: form.mode, fixedAmountCents: form.fixedAmountCents, hourlyRateCents: form.hourlyRateCents,
        percentageBasisPoints: form.percentageBasisPoints, extraCents: form.extraCents, serviceRates: form.serviceRates, note: form.note,
      });
      toast("Regola informativa salvata; non genera compensi"); onSaved();
    } catch (e) { setError(e); } finally { setSaving(false); }
  };
  return <div className="card space-y-3">
    <div className="flex items-center justify-between gap-3"><h3 className="font-bold">{row.name}</h3><span className="badge bg-amber-100 text-amber-800">Calcolo automatico disattivato</span></div>
    <Field label="Modalità di riferimento"><select className="input" value={form.mode} onChange={(e) => update("mode", e.target.value)}><option value="non_configurato">Non configurato</option><option value="fisso">Importo fisso</option><option value="orario">Tariffa oraria</option><option value="per_servizio">Per prestazione</option><option value="percentuale">Percentuale</option></select></Field>
    {form.mode === "fisso" && <Field label="Importo fisso (€)"><input className="input" type="number" min="0" step="0.01" value={numberInput(form.fixedAmountCents)} onChange={(e) => update("fixedAmountCents", e.target.value === "" ? null : euroInput(e.target.value))} /></Field>}
    {form.mode === "orario" && <Field label="Tariffa oraria (€)"><input className="input" type="number" min="0" step="0.01" value={numberInput(form.hourlyRateCents)} onChange={(e) => update("hourlyRateCents", e.target.value === "" ? null : euroInput(e.target.value))} /></Field>}
    {form.mode === "percentuale" && <Field label="Percentuale (%)"><input className="input" type="number" min="0" max="100" step="0.01" value={form.percentageBasisPoints == null ? "" : (form.percentageBasisPoints / 100).toFixed(2)} onChange={(e) => update("percentageBasisPoints", e.target.value === "" ? null : Math.round(Number(e.target.value.replace(",", ".")) * 100))} /></Field>}
    <Field label="Extra concordati (€)"><input className="input" type="number" min="0" step="0.01" value={numberInput(form.extraCents)} onChange={(e) => update("extraCents", e.target.value === "" ? null : euroInput(e.target.value))} /></Field>
    {form.mode === "per_servizio" && <div className="space-y-2"><p className="text-sm font-semibold">Importo indicativo per prestazione</p>{services.filter((s) => s.active).map((service) => <Field key={service.id} label={service.name}><input className="input" type="number" min="0" step="0.01" value={numberInput(form.serviceRates?.[String(service.id)])} onChange={(e) => {
      const serviceRates = { ...(form.serviceRates || {}) };
      if (e.target.value === "") delete serviceRates[String(service.id)]; else serviceRates[String(service.id)] = euroInput(e.target.value);
      update("serviceRates", serviceRates);
    }} /></Field>)}</div>}
    <Field label="Nota interna"><textarea className="input min-h-16" value={form.note || ""} onChange={(e) => update("note", e.target.value)} /></Field>
    <ErrorBox error={error} /><button disabled={saving} className="btn-outline min-h-11"><Save size={15} />{saving ? "Salvo…" : "Salva riferimento"}</button>
  </div>;
}

export default function EconomyPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const [tab, setTab] = useState("riepilogo");
  const [range, setRange] = useState<Range>("month");
  const initial = datesFor("month");
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [channel, setChannel] = useState("");
  const [method, setMethod] = useState("");
  const [category, setCategory] = useState("");
  const [operatorId, setOperatorId] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [serviceId, setServiceId] = useState("");
  const [search, setSearch] = useState("");
  const [payingExpense, setPayingExpense] = useState<any | null>(null);
  const [paidAt, setPaidAt] = useState(dayInRome());
  const [paymentMethod, setPaymentMethod] = useState("");
  const params = useMemo(() => {
    const p = new URLSearchParams({ from, to });
    if (channel) p.set("channel", channel);
    if (method) p.set("method", method);
    if (category) p.set("category", category);
    if (operatorId) p.set("operatorId", operatorId);
    if (supplierId) p.set("supplierId", supplierId);
    if (serviceId) p.set("serviceId", serviceId);
    if (search.trim()) p.set("q", search.trim());
    return p.toString();
  }, [from, to, channel, method, category, operatorId, supplierId, serviceId, search]);
  const reportQuery = useQuery<any>({ queryKey: ["economic-dashboard", params], queryFn: () => get(`/api/admin/economic-dashboard?${params}`) });
  const expenseQuery = useQuery<any[]>({ queryKey: ["economic-expenses", from, to], queryFn: () => get(`/api/admin/expenses?from=${from}&to=${to}`) });
  const suppliersQuery = useQuery<any>({ queryKey: ["economic-suppliers"], queryFn: () => get("/api/admin/suppliers?pageSize=500") });
  const productsQuery = useQuery<any>({ queryKey: ["economic-products"], queryFn: () => get("/api/admin/products?pageSize=500&active=true") });
  const operatorsQuery = useQuery<any[]>({ queryKey: ["economic-operators"], queryFn: () => get("/api/admin/operators") });
  const servicesQuery = useQuery<any[]>({ queryKey: ["economic-services"], queryFn: () => get("/api/admin/services") });
  const profilesQuery = useQuery<any>({ queryKey: ["operator-cost-profiles"], queryFn: () => get("/api/admin/operator-cost-profiles"), enabled: tab === "operatori" });
  const recurringQuery = useQuery<any[]>({ queryKey: ["expense-recurring"], queryFn: () => get("/api/admin/expense-recurring"), enabled: tab === "spese" });
  const report = reportQuery.data;
  const exportHref = (format: string) => `/api/admin/economic-dashboard/export?${params}&format=${format}`;
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["economic-dashboard"] });
    qc.invalidateQueries({ queryKey: ["economic-expenses"] });
    qc.invalidateQueries({ queryKey: ["operator-cost-profiles"] });
    qc.invalidateQueries({ queryKey: ["expense-recurring"] });
  };
  const setRangeValue = (value: Range) => {
    setRange(value);
    if (value !== "custom") { const dates = datesFor(value); setFrom(dates.from); setTo(dates.to); }
  };
  const markPaid = async () => {
    if (!payingExpense || !paidAt || !paymentMethod) return;
    try {
      await patch(`/api/admin/expenses/${payingExpense.id}`, { status: "pagata", paidAt, paymentMethod });
      toast("Pagamento registrato"); setPayingExpense(null); setPaymentMethod(""); refresh();
    } catch (e: any) { toast(e?.message || "Non è stato possibile aggiornare la spesa", "err"); }
  };
  const cancelExpense = async (expense: any) => {
    if (!window.confirm("Annullare questa voce? La spesa resterà nello storico; per un acquisto verrà stornato anche il carico di magazzino.")) return;
    try {
      await patch(`/api/admin/expenses/${expense.id}`, { status: "annullata" });
      toast("Voce annullata"); refresh();
    } catch (e: any) { toast(e?.message || "Non è stato possibile annullare la voce", "err"); }
  };
  const generateRecurring = async () => {
    const month = dayInRome().slice(0, 7);
    try {
      const result = await post("/api/admin/expense-recurring/generate", { month });
      toast(`Costi ricorrenti ${month}: ${result.created} create, ${result.skipped} già presenti`);
      refresh();
    } catch (e: any) { toast(e?.message || "Generazione non riuscita", "err"); }
  };
  const maxDaily = Math.max(1, ...(report?.income?.daily || []).map((x: any) => Number(x.cents)));
  const categories = report?.income?.byCategory || [];
  const suppliers = (suppliersQuery.data?.rows || []).filter((x: any) => x.active);
  const products = (productsQuery.data?.rows || []).filter((x: any) => x.active);
  const operators = operatorsQuery.data || [];
  const services = servicesQuery.data || [];
  const allCategories = [...new Set([...(categories || []).map((x: any) => x.category), ...(report?.ledger || []).map((x: any) => x.category)].filter(Boolean))];
  const visibleExpenses = useMemo(() => (expenseQuery.data || []).filter((row: any) =>
    (!search.trim() || [row.description, row.category, row.documentNumber, row.supplierName, row.operatorName, row.notes].filter(Boolean).join(" ").toLocaleLowerCase("it-IT").includes(search.trim().toLocaleLowerCase("it-IT"))) &&
    (!category || row.category === category) &&
    (!method || row.paymentMethod === method) &&
    (!operatorId || String(row.operatorId) === operatorId) &&
    (!supplierId || String(row.supplierId) === supplierId),
  ), [expenseQuery.data, search, category, method, operatorId, supplierId]);

  return <div className="space-y-4">
    <PageTitle title="Spese e prima nota" subtitle="Costi, acquisti e riepilogo gestionale. Per ricevere denaro dai clienti usa Incassi e sospesi." />
    <div className="card space-y-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Intervallo"><select className="input" value={range} onChange={(e) => setRangeValue(e.target.value as Range)}>{Object.entries(rangeLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Dal"><input className="input" type="date" value={from} onChange={(e) => { setRange("custom"); setFrom(e.target.value); }} /></Field>
        <Field label="Al"><input className="input" type="date" value={to} onChange={(e) => { setRange("custom"); setTo(e.target.value); }} /></Field>
        <Field label="Canale"><select className="input" value={channel} onChange={(e) => setChannel(e.target.value)}><option value="">Tutti</option><option value="toelettatura">Toelettatura</option><option value="selfservice">Self-service</option><option value="shop">Shop</option><option value="shop_online">Shop online</option><option value="shop_negozio">Shop in negozio</option><option value="pensione">Pensione</option><option value="altro">Altro</option></select></Field>
         <Field label="Categoria"><select className="input" value={category} onChange={(e) => setCategory(e.target.value)}><option value="">Tutte</option>{allCategories.map((value: any) => <option key={value} value={value}>{value}</option>)}</select></Field>
         <Field label="Metodo"><select className="input" value={method} onChange={(e) => setMethod(e.target.value)}><option value="">Tutti</option>{["contanti", "pos", "bonifico", "bonifico_istantaneo", "satispay", "online", "altro"].map((x) => <option key={x} value={x}>{x.replaceAll("_", " ")}</option>)}</select></Field>
        <Field label="Operatore"><select className="input" value={operatorId} onChange={(e) => setOperatorId(e.target.value)}><option value="">Tutti</option>{operators.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
         <Field label="Fornitore (costi)"><select className="input" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}><option value="">Tutti</option>{suppliers.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
         <Field label="Prestazione"><select className="input" value={serviceId} onChange={(e) => setServiceId(e.target.value)}><option value="">Tutte</option>{services.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
          <Field label="Ricerca"><span className="relative block"><Search size={16} className="absolute left-3 top-3 text-slate-400" /><input className="input pl-9" maxLength={120} placeholder="Descrizione, fornitore, operatore…" value={search} onChange={(e) => setSearch(e.target.value)} /></span></Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <a className="btn-outline min-h-11" href={exportHref("csv")}><Download size={15} /> CSV</a>
        <a className="btn-outline min-h-11" href={exportHref("xlsx")}><Download size={15} /> Excel</a>
        <a className="btn-outline min-h-11" href={exportHref("pdf")}><Download size={15} /> PDF</a>
        {reportQuery.isFetching && <span className="self-center text-sm text-slate-500">Aggiornamento…</span>}
      </div>
    </div>
    <Tabs value={tab} onChange={setTab} items={[
      { value: "riepilogo", label: "Riepilogo" }, { value: "prima-nota", label: "Prima nota" },
      { value: "spese", label: "Spese e scadenze" }, { value: "acquisti", label: "Acquisti fornitori" },
      { value: "operatori", label: "Costi operatori" },
    ]} />
    {reportQuery.isLoading ? <Spinner /> : reportQuery.error ? <ErrorBox error={reportQuery.error} /> : report && tab === "riepilogo" && <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <SummaryCard title="Incassato netto" value={euro(report.totals.receivedCents)} hint="Pagamenti registrati, rimborsi e self-service inclusi" icon={TrendingUp} positive />
        <SummaryCard title="Uscite registrate" value={euro(report.totals.paidExpensesCents)} hint="Spese pagate e liquidazioni già pagate" icon={TrendingDown} />
        <SummaryCard title="Saldo gestionale" value={euro(report.totals.netManagedCents)} hint="Incassi netti meno uscite registrate" icon={Wallet} />
        <SummaryCard title="Crediti clienti" value={euro(report.totals.receivablesCents)} hint="Saldo aperto complessivo, indipendente dal periodo selezionato" icon={Wallet} />
        <SummaryCard title="Debiti da pagare" value={euro(report.totals.payablesCents)} hint={`Scaduti nel periodo: ${euro(report.totals.overduePayablesCents)}`} icon={Wallet} />
        <SummaryCard title="Scontrino medio gestionale" value={report.totals.averageReceiptCents == null ? "—" : euro(report.totals.averageReceiptCents)} hint="Incassi netti divisi per operazioni registrate" icon={TrendingUp} />
        <SummaryCard title="Margine prodotti registrato" value={report.totals.productMarginCents == null ? "—" : euro(report.totals.productMarginCents)} hint={report.totals.productMarginCents == null ? "Nessuno snapshot costo disponibile per il periodo" : `${report.totals.productMarginLines} righe con costo noto; storici non stimati`} icon={Wallet} />
        <SummaryCard title="Appuntamenti" value={String(report.totals.appointmentCount)} hint="In base alla data dell’appuntamento" icon={TrendingUp} />
        <SummaryCard title="Soggiorni pensione" value={String(report.totals.boardingCount)} hint="Richieste non annullate nel periodo" icon={Wallet} />
        <SummaryCard title="Vendite shop" value={String(report.totals.salesCount)} hint="Ordini con almeno un incasso nel periodo" icon={TrendingUp} />
        <SummaryCard title="Incassi self-service" value={String(report.totals.selfserviceCount)} hint="Movimenti del registro self-service" icon={Wallet} />
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <section className="card"><h2 className="mb-3 font-bold">Incassi per categoria</h2>{!categories.length ? <p className="text-sm text-slate-500">Nessun incasso nel periodo.</p> : <div className="space-y-3">{categories.map((x: any) => {
          const max = Math.max(1, ...categories.map((y: any) => Number(y.cents)));
          return <div key={x.category}><div className="mb-1 flex justify-between gap-2 text-sm"><span>{x.category}</span><b>{euro(x.cents)}</b></div><div className="h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-brand-blue" style={{ width: `${Math.max(2, Number(x.cents) / max * 100)}%` }} /></div></div>;
        })}</div>}</section>
        <section className="card"><h2 className="mb-3 font-bold">Andamento giornaliero</h2>{!report.income.daily?.length ? <p className="text-sm text-slate-500">Nessun movimento nel periodo.</p> : <div className="max-h-72 space-y-2 overflow-y-auto">{report.income.daily.map((x: any) => <div key={x.day} className="grid grid-cols-[6rem_1fr_6rem] items-center gap-2 text-xs"><span>{x.day}</span><div className="h-2 rounded-full bg-slate-100"><div className="h-2 rounded-full bg-teal-500" style={{ width: `${Math.max(2, Number(x.cents) / maxDaily * 100)}%` }} /></div><b className="text-right">{euro(x.cents)}</b></div>)}</div>}</section>
        <section className="card"><h2 className="mb-3 font-bold">Incassi per operatore</h2>{!report.income.byOperator?.length ? <p className="text-sm text-slate-500">Nessun incasso attribuito nel periodo.</p> : <div className="space-y-2">{report.income.byOperator.map((x: any) => <div key={x.id} className="flex justify-between gap-3 border-b border-slate-100 py-2 text-sm"><span>{x.name}</span><b>{euro(x.revenue)}</b></div>)}</div>}</section>
        <section className="card"><h2 className="mb-3 font-bold">Costi per operatore</h2>{!report.byCostOperator?.length ? <p className="text-sm text-slate-500">Nessun costo attribuito nel periodo.</p> : <div className="space-y-2">{report.byCostOperator.map((x: any) => <div key={x.id} className="flex flex-wrap justify-between gap-2 border-b border-slate-100 py-2 text-sm"><span>{x.name}</span><span>Pagato {euro(x.paidCents)} · da pagare {euro(x.dueCents)}</span></div>)}</div>}</section>
        <section className="card"><h2 className="mb-3 font-bold">Costi per fornitore</h2>{!report.byCostSupplier?.length ? <p className="text-sm text-slate-500">Nessun costo attribuito nel periodo.</p> : <div className="space-y-2">{report.byCostSupplier.map((x: any) => <div key={x.id} className="flex flex-wrap justify-between gap-2 border-b border-slate-100 py-2 text-sm"><span>{x.name}</span><span>Pagato {euro(x.paidCents)} · da pagare {euro(x.dueCents)}</span></div>)}</div>}</section>
      </div>
      <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{report.note} Gli importi mancanti restano non disponibili: non vengono stimati.</p>
    </>}
    {tab === "prima-nota" && report && <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
      <table className="table-dp min-w-[850px]"><thead><tr><th>Data</th><th>Fonte</th><th>Descrizione</th><th>Categoria</th><th>Stato</th><th>Metodo</th><th className="text-right">Importo</th></tr></thead>
        <tbody>{report.ledger.map((row: any) => <tr key={`${row.source}-${row.sourceId}`}><td>{row.day}</td><td>{row.source}</td><td>{row.description}</td><td>{row.category}</td><td>{row.status}</td><td>{row.method || "—"}</td><td className={`text-right font-bold ${row.direction === "uscita" ? "text-red-700" : row.direction === "debito" ? "text-amber-700" : "text-emerald-700"}`}>{row.direction === "uscita" ? "−" : row.direction === "debito" ? "Da pagare · " : "+"}{euro(row.amountCents)}</td></tr>)}
          {!report.ledger.length && <tr><td colSpan={7} className="py-8 text-center text-slate-500">Nessun movimento nel periodo.</td></tr>}</tbody>
      </table>
    </div>}
    {tab === "spese" && <>
      <ExpenseForm suppliers={suppliers} operators={operators} onSaved={refresh} />
      <RecurringExpenseForm suppliers={suppliers} operators={operators} onSaved={() => qc.invalidateQueries({ queryKey: ["expense-recurring"] })} />
      <section className="card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="font-bold text-brand-navy">Costi ricorrenti</h2><p className="text-xs text-slate-500">La generazione è manuale e idempotente: non ci sono processi sempre attivi.</p></div><button className="btn-outline min-h-11" onClick={() => void generateRecurring()}><Plus size={14} /> Genera per il mese corrente</button></div>
        {recurringQuery.isLoading ? <Spinner /> : !recurringQuery.data?.length ? <p className="text-sm text-slate-500">Nessuna ricorrenza impostata.</p> : <div className="space-y-2">{recurringQuery.data.map((x: any) => <div key={x.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3">
          <div><b>{x.description}</b><p className="text-xs text-slate-500">{x.category} · {euro(x.amountCents)} · {x.frequency === "annuale" ? `annuale, mese ${x.monthOfYear}` : "mensile"}, giorno {x.dayOfMonth} · dal {x.startDate}{x.endDate ? ` al ${x.endDate}` : ""}</p></div>
           <button className="btn-outline min-h-11" onClick={async () => { try { await patch(`/api/admin/expense-recurring/${x.id}`, { active: !x.active }); toast(x.active ? "Ricorrenza disattivata" : "Ricorrenza attivata"); refresh(); } catch (e: any) { toast(e.message, "err"); } }}>{x.active ? "Disattiva" : "Riattiva"}</button>
        </div>)}</div>}
      </section>
      {payingExpense && <section className="card space-y-3 border-2 border-brand-blue">
        <h2 className="font-bold text-brand-navy">Registra pagamento: {payingExpense.description}</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Data effettiva"><input className="input" type="date" value={paidAt} onChange={(e) => setPaidAt(e.target.value)} /></Field>
          <Field label="Metodo di pagamento"><select className="input" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}><option value="">Seleziona…</option>{["contanti", "pos", "bonifico", "bonifico_istantaneo", "satispay", "online", "altro"].map((x) => <option key={x} value={x}>{x.replaceAll("_", " ")}</option>)}</select></Field>
        </div>
        <div className="flex flex-wrap gap-2"><button className="btn-primary min-h-11" disabled={!paidAt || !paymentMethod} onClick={() => void markPaid()}>Conferma pagamento</button><button className="btn-outline min-h-11" onClick={() => setPayingExpense(null)}>Annulla</button></div>
      </section>}
      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
        <table className="table-dp min-w-[800px]"><thead><tr><th>Data</th><th>Descrizione</th><th>Categoria</th><th>Fornitore/operatore</th><th>Scadenza</th><th>Stato</th><th>Importo</th><th /></tr></thead>
          <tbody>{visibleExpenses.map((x: any) => <tr key={x.id}><td>{x.expenseDate}</td><td>{x.description}{x.documentNumber && <span className="block text-xs text-slate-500">Documento {x.documentNumber}</span>}</td><td>{x.category}</td><td>{x.supplierName || x.operatorName || "—"}</td><td>{x.dueDate || "—"}</td><td>{x.status}</td><td>{euro(x.amountCents)}</td><td><div className="flex flex-wrap gap-1">{x.status === "da_pagare" && <><button className="btn-outline btn-sm min-h-11" onClick={() => { setPayingExpense(x); setPaidAt(dayInRome()); setPaymentMethod(""); }}>Segna pagata</button><button className="btn-outline btn-sm min-h-11" onClick={() => void cancelExpense(x)}>Annulla voce</button></>}<ExpenseAttachment expense={x} onChanged={refresh} /></div></td></tr>)}
            {!visibleExpenses.length && <tr><td colSpan={8} className="py-8 text-center text-slate-500">Nessuna spesa per i filtri selezionati.</td></tr>}</tbody>
        </table>
      </div>
    </>}
    {tab === "acquisti" && <>
      <PurchaseForm suppliers={suppliers} products={products} onSaved={refresh} />
      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
        <table className="table-dp min-w-[900px]"><thead><tr><th>Data</th><th>Documento</th><th>Fornitore</th><th>Righe merce</th><th>Scadenza</th><th>Stato</th><th>Totale</th><th>Allegato</th></tr></thead>
          <tbody>{visibleExpenses.filter((x: any) => x.sourceType === "acquisto").map((x: any) => <tr key={x.id}><td>{x.expenseDate}</td><td>{x.documentNumber || x.description}</td><td>{x.supplierName || "—"}</td><td>{x.items?.map((line: any) => `${line.productNameSnapshot} × ${line.quantity}`).join(", ") || "—"}</td><td>{x.dueDate || "—"}</td><td>{x.status}</td><td>{euro(x.amountCents)}</td><td><ExpenseAttachment expense={x} onChanged={refresh} /></td></tr>)}
            {!visibleExpenses.some((x: any) => x.sourceType === "acquisto") && <tr><td colSpan={8} className="py-8 text-center text-slate-500">Nessun acquisto per i filtri selezionati.</td></tr>}</tbody>
        </table>
      </div>
    </>}
    {tab === "operatori" && <div className="space-y-4">
      <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Le modalità sono solo riferimenti interni. Non calcolano né registrano compensi automaticamente; i compensi già presenti continuano a seguire il flusso attuale delle liquidazioni.</p>
      {profilesQuery.isLoading ? <Spinner /> : <div className="grid gap-3 xl:grid-cols-2">{profilesQuery.data?.operators?.map((row: any) => <OperatorCostCard key={row.id} row={row} services={profilesQuery.data.services} onSaved={() => qc.invalidateQueries({ queryKey: ["operator-cost-profiles"] })} />)}</div>}
    </div>}
  </div>;
}
