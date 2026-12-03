import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { PageTitle, Tabs, Spinner, Modal, Field, MoneyInput, Check, ErrorBox, Empty, StatusBadge, useToast } from "@/components/ui";
import { del, get, patch, post } from "@/lib/api";
import { useMe, can } from "@/lib/auth";
import { todayISO, addDaysISO, weekdayISO, romeParts, fmtDay, fmtDateTime } from "@/lib/format";
import { STATUS_COLORS, STATUS_LABELS, WEEKDAYS, BOARDING_STATUS, euro } from "@shared/constants";
import AppointmentDetail, { useAdminOperators, useAdminResources } from "./AppointmentDetail";
import AgendaDay from "./AgendaDay";
import { isPendingRequest, planningStart, requestColor } from "@shared/agenda-planning";
import { CounterSale, QuickBoarding } from "./Shop";

type View = "giorno" | "settimana" | "mese";

function rangeFor(view: View, day: string) {
  if (view === "giorno") return { from: day, to: day };
  if (view === "settimana") { const wd = (weekdayISO(day) + 6) % 7; const from = addDaysISO(day, -wd); return { from, to: addDaysISO(from, 6) }; }
  const from = day.slice(0, 8) + "01"; const [y, m] = day.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate(); return { from, to: `${day.slice(0, 8)}${String(last).padStart(2, "0")}` };
}

export default function Agenda() {
  const qc = useQueryClient();
  const { data: me } = useMe();
  const [view, setView] = useState<View>("giorno");
  const [day, setDay] = useState(todayISO());
  const [opFilter, setOpFilter] = useState<string>("");
  const [showArchived, setShowArchived] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [slot, setSlot] = useState<{ date: string; time: string; operatorId: number | null } | null>(null);
  const [createKind, setCreateKind] = useState<"choose" | "appointment" | "selfservice" | "boarding" | "entry" | "sale" | null>(null);
  const [saleOpen, setSaleOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState<any>(null);
  const { data: ops } = useAdminOperators();
  const r = rangeFor(view, day);
  const { data, isLoading, error } = useQuery<any[]>({ queryKey: ["agenda", r.from, r.to, opFilter], queryFn: () => get(`/api/admin/appointments?from=${r.from}&to=${r.to}${opFilter ? `&operatorId=${opFilter}` : ""}`), refetchInterval: 30_000 });
  const { data: entries } = useQuery<any[]>({ queryKey: ["agenda-entries", r.from, r.to], queryFn: () => get(`/api/admin/agenda-entries?from=${r.from}&to=${r.to}`), refetchInterval: 30_000 });
  const { data: boarding } = useQuery<any[]>({ queryKey: ["agenda-boarding", r.from, r.to], queryFn: () => get(`/api/admin/boarding?from=${r.from}&to=${r.to}`), enabled: can(me ?? null, "pensione"), refetchInterval: 30_000 });
  const toast = useToast();
  const step = view === "giorno" ? 1 : view === "settimana" ? 7 : 30;
  const move = (n: number) => setDay(view === "mese" ? (() => { const [y, m] = day.split("-").map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.toISOString().slice(0, 10); })() : addDaysISO(day, n * step));
  const visibleOps = (ops || []).filter((o) => (o.active || showArchived || String(o.id) === opFilter) && (!opFilter || String(o.id) === opFilter));
  const archivedWithAppointments = (ops || []).filter(o => !o.active && data?.some(a => a.operatorId === o.id || a.workSteps?.some((s: any) => s.operatorId === o.id)));

  return (
    <div>
      <PageTitle title="Agenda" subtitle={view === "giorno" ? `${WEEKDAYS[weekdayISO(day)]} ${fmtDay(day)}` : `${fmtDay(r.from)} – ${fmtDay(r.to)}`}>
        {can(me ?? null, "agenda_edit") && <button className="btn-primary btn-sm" onClick={() => { setSlot({ date: day, time: "", operatorId: null }); setCreateKind("choose"); }}><Plus size={14} /> Nuovo elemento</button>}
      </PageTitle>
      {(ops || []).some(o => !o.active) && <div className="mb-3 rounded-xl border bg-slate-50 p-3 text-sm">
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={showArchived} onChange={e => setShowArchived(e.target.checked)} />Mostra operatori archiviati nell’agenda</label>
        {!showArchived && archivedWithAppointments.length > 0 && <p className="text-amber-800">Ci sono appuntamenti assegnati a {archivedWithAppointments.length} operatori archiviati nel periodo. Mostrali per consultarli o riassegnarli: non sono stati cancellati.</p>}
      </div>}
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2">
        <Tabs value={view} onChange={setView} items={[{ value: "giorno", label: "Giorno" }, { value: "settimana", label: "Settimana" }, { value: "mese", label: "Mese" }]} />
        <div className="mb-2 flex max-w-full flex-wrap items-center gap-1">
          <button className="btn-ghost btn-sm" onClick={() => move(-1)} aria-label="Precedente"><ChevronLeft size={16} /></button>
          <button className="btn-outline btn-sm" onClick={() => setDay(todayISO())}>Oggi</button>
          <button className="btn-ghost btn-sm" onClick={() => move(1)} aria-label="Successivo"><ChevronRight size={16} /></button>
          <label className="ml-1 flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-2">
            <span className="text-sm font-bold text-brand-navy">{WEEKDAYS[weekdayISO(day)]}</span>
            <input type="date" aria-label="Giorno in agenda" className="input w-36 border-0 px-1" value={day} onChange={(e) => /^\d{4}-\d{2}-\d{2}$/.test(e.target.value) && setDay(e.target.value)} />
          </label>
          <select className="input w-44 max-w-full" value={opFilter} onChange={(e) => setOpFilter(e.target.value)} aria-label="Operatore">
            <option value="">Tutti gli operatori</option>{ops?.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </div>
      </div>
      <div className="mb-3 flex flex-wrap gap-x-3 gap-y-1 text-xs">{Object.entries(STATUS_LABELS).filter(([k]) => !["annullata", "rifiutata"].includes(k)).map(([k, v]) => <span key={k} className="flex items-center gap-1"><span className="h-3 w-3 rounded" style={{ background: isPendingRequest(k) ? requestColor : STATUS_COLORS[k] }} />{v}</span>)}</div>
      <ErrorBox error={error} />
      {can(me ?? null, "pensione") && !!boarding?.length && <BoardingTimeline from={r.from} to={r.to} stays={boarding} />}
      {!!entries?.length && <div className="mb-3 rounded-xl border border-slate-200 bg-white p-3">
        <h3 className="mb-2 text-sm font-bold text-brand-navy">Note e blocchi nel periodo</h3>
        <div className="flex flex-wrap gap-2">{entries.map((entry: any) => <div key={entry.id} className={`flex max-w-full items-center gap-2 rounded-lg border px-3 py-2 text-xs ${entry.kind === "blocco" ? "border-amber-200 bg-amber-50" : "border-sky-200 bg-sky-50"}`}>
          <button className="text-left" onClick={() => { setSlot({ date: romeParts(entry.startAt).day, time: romeParts(entry.startAt).time, operatorId: entry.operatorId ?? null }); setEditingEntry(entry); setCreateKind("entry"); }}>
            <b>{entry.kind === "blocco" ? "Blocco" : "Nota"} · {fmtDateTime(entry.startAt)}</b> — {entry.title}
            <span className="ml-1 text-slate-600">{entry.operatorName || entry.resourceName || (entry.kind === "blocco" ? "Salone" : "Generale")}</span>
          </button>
          {can(me ?? null, "agenda_edit") && <button className="ml-1 rounded px-1 font-bold text-red-700" aria-label="Elimina nota o blocco" onClick={async () => {
            if (!confirm("Eliminare questa voce di agenda?")) return;
            try { await del(`/api/admin/agenda-entries/${entry.id}`); await qc.invalidateQueries({ queryKey: ["agenda-entries"] }); toast("Voce di agenda eliminata"); }
            catch { toast("Non è stato possibile eliminare la voce"); }
          }}>×</button>}
        </div>)}</div>
      </div>}
      {isLoading ? <Spinner /> : view === "giorno" ? <AgendaDay day={day} apps={data || []} ops={visibleOps} onOpen={setOpen}
        onCreateAt={(date, time, operatorId) => { if (!can(me ?? null, "agenda_edit")) return; setSlot({ date, time, operatorId }); setCreateKind("choose"); }} />
        : view === "settimana" ? <WeekView from={r.from} apps={data || []} onOpen={setOpen} onDay={(d) => { setDay(d); setView("giorno"); }} />
        : <MonthView from={r.from} to={r.to} apps={data || []} onDay={(d) => { setDay(d); setView("giorno"); }} />}
      <AppointmentDetail id={open} onClose={() => setOpen(null)} />
      {slot && createKind === "choose" && <Modal open onClose={() => { setSlot(null); setCreateKind(null); }} title="Cosa vuoi inserire?" wide>
        <div className="grid gap-2 sm:grid-cols-2">
          <button className="btn-primary min-h-14" onClick={() => setCreateKind("appointment")}>Appuntamento</button>
          <button className="btn-outline min-h-14" onClick={() => setCreateKind("selfservice")}>Self-service</button>
          {can(me ?? null, "pensione") && can(me ?? null, "clienti") && <button className="btn-outline min-h-14" onClick={() => setCreateKind("boarding")}>Pensione</button>}
          <button className="btn-outline min-h-14" onClick={() => setCreateKind("entry")}>Nota o blocco orario</button>
          {can(me ?? null, "shop") && can(me ?? null, "pagamenti") && <button className="btn-outline min-h-14" onClick={() => { setSlot(null); setCreateKind(null); setSaleOpen(true); }}>Vendita al banco</button>}
        </div>
        <p className="mt-3 text-xs text-slate-500">La vendita al banco non crea un appuntamento né occupa una fascia. La pensione resta gestita nel modulo Pensione.</p>
      </Modal>}
      {slot && createKind === "appointment" && <NewAppointment day={slot.date} time={slot.time} operatorId={slot.operatorId} onCreated={setOpen} onClose={() => { setSlot(null); setCreateKind(null); }} />}
      {slot && createKind === "selfservice" && <NewAppointment day={slot.date} time={slot.time} operatorId={null} selfService onCreated={setOpen} onClose={() => { setSlot(null); setCreateKind(null); }} />}
      {slot && createKind === "boarding" && <QuickBoarding date={slot.date} time={slot.time} onCreated={() => { setSlot(null); setCreateKind(null); }} onClose={() => { setSlot(null); setCreateKind(null); }} />}
      {slot && createKind === "entry" && <AgendaEntryEditor date={slot.date} time={slot.time} operatorId={slot.operatorId} entry={editingEntry} onClose={() => { setSlot(null); setCreateKind(null); setEditingEntry(null); }} />}
      {saleOpen && <CounterSale onClose={() => setSaleOpen(false)} />}
    </div>
  );
}

function WeekView({ from, apps, onOpen, onDay }: { from: string; apps: any[]; onOpen: (id: number) => void; onDay: (d: string) => void }) {
  const days = Array.from({ length: 7 }, (_, i) => addDaysISO(from, i));
  return (
    <div className="grid gap-2 md:grid-cols-7">
      {days.map((d) => {
        const list = apps.filter((a) => romeParts(planningStart(a)).day === d);
        return (
          <div key={d} className={`min-h-[160px] rounded-2xl border bg-white p-2 ${d === todayISO() ? "border-brand-turquoise" : "border-slate-200"}`}>
            <button className="mb-2 w-full text-left text-sm font-bold text-brand-navy" onClick={() => onDay(d)}>{WEEKDAYS[weekdayISO(d)].slice(0, 3)} {d.slice(8)}/{d.slice(5, 7)} <span className="text-xs font-normal text-slate-400">({list.length})</span></button>
            <div className="space-y-1">{list.map((a) => (
              <button key={a.id} onClick={() => onOpen(a.id)} className="block min-h-11 w-full rounded-lg px-2 py-1 text-left text-xs" style={{ background: (isPendingRequest(a.status) ? requestColor : STATUS_COLORS[a.status]) + "22", borderLeft: `3px solid ${isPendingRequest(a.status) ? requestColor : a.operatorColor || STATUS_COLORS[a.status]}` }}>
                <b>{romeParts(planningStart(a)).time}</b> {a.dogName}<br /><span className="text-slate-600">{isPendingRequest(a.status) ? "Da confermare · " : ""}{a.serviceName}</span>
              </button>
            ))}</div>
          </div>
        );
      })}
    </div>
  );
}

function MonthView({ from, to, apps, onDay }: { from: string; to: string; apps: any[]; onDay: (d: string) => void }) {
  const lead = (weekdayISO(from) + 6) % 7;
  const days: (string | null)[] = [...Array(lead).fill(null)];
  for (let d = from; d <= to; d = addDaysISO(d, 1)) days.push(d);
  return (
    <div className="grid grid-cols-7 gap-1">
      {["Lun", "Mar", "Mer", "Gio", "Ven", "Sab", "Dom"].map((w) => <div key={w} className="p-1 text-center text-xs font-bold text-slate-500">{w}</div>)}
      {days.map((d, i) => {
        if (!d) return <div key={"e" + i} />;
        const list = apps.filter((a) => romeParts(planningStart(a)).day === d);
        const pending = list.filter((a) => ["richiesta", "in_valutazione"].includes(a.status)).length;
        return (
          <button key={d} onClick={() => onDay(d)} className={`min-h-[80px] rounded-xl border bg-white p-1.5 text-left text-xs ${d === todayISO() ? "border-brand-turquoise" : "border-slate-200"}`}>
            <b className="text-brand-navy">{Number(d.slice(8))}</b>
            {list.length > 0 && <p className="mt-1 font-semibold">{list.length} app.</p>}
            {pending > 0 && <p className="text-amber-600">{pending} da confermare</p>}
          </button>
        );
      })}
    </div>
  );
}

function BoardingTimeline({ from, to, stays }: { from: string; to: string; stays: any[] }) {
  const days: string[] = [];
  for (let date = from; date <= to; date = addDaysISO(date, 1)) days.push(date);
  const offset = (date: string) => Math.floor((Date.parse(`${date}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
  const rows = stays.map((stay) => ({
    ...stay,
    timelineStart: stay.status === "proposta" && stay.proposedStart ? stay.proposedStart : stay.startDate,
    timelineEnd: stay.status === "proposta" && stay.proposedEnd ? stay.proposedEnd : stay.endDate,
  })).filter((stay) => ["richiesta", "info_richieste", "proposta", "confermata", "in_corso", "completata"].includes(stay.status) && stay.timelineStart <= to && stay.timelineEnd >= from);
  if (!rows.length || !days.length) return null;
  return <section className="mb-3 overflow-x-auto rounded-2xl border border-slate-200 bg-white p-3">
    <h3 className="mb-2 text-sm font-bold text-brand-navy">Pensioni · soggiorni sul calendario</h3>
    <div className="min-w-[700px]" style={{ display: "grid", gridTemplateColumns: `150px repeat(${days.length}, minmax(40px, 1fr))` }}>
      <div className="border-b border-slate-200 p-1 text-xs font-bold text-slate-500">Cane / cliente</div>
      {days.map((date) => <div key={date} className="border-b border-slate-200 p-1 text-center text-[10px] font-semibold text-slate-500">{WEEKDAYS[weekdayISO(date)].slice(0, 2)} {date.slice(8)}</div>)}
      {rows.map((stay) => {
        const start = Math.max(0, offset(stay.timelineStart));
        const end = Math.min(days.length - 1, offset(stay.timelineEnd));
        const color = ["richiesta", "info_richieste", "proposta"].includes(stay.status) ? "bg-orange-600" : stay.status === "in_corso" ? "bg-emerald-700" : stay.status === "completata" ? "bg-slate-500" : "bg-brand-blue";
        return <div key={stay.id} className="contents">
          <div className="border-b border-slate-100 py-2 pr-2 text-xs"><Link href="/admin/pensione" className="font-bold text-brand-blue underline">{stay.dogName}</Link><span className="block truncate text-slate-500">{stay.customer}</span></div>
          <div className="relative col-span-full h-10 border-b border-slate-100" style={{ gridColumn: `2 / span ${days.length}` }}>
            <div className="absolute inset-0 grid" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(40px, 1fr))` }}>{days.map((date) => <span key={date} className="border-r border-slate-100" />)}</div>
            <Link href="/admin/pensione" title={`${stay.dogName}: ${fmtDay(stay.timelineStart)} – ${fmtDay(stay.timelineEnd)}; ${BOARDING_STATUS[stay.status] || stay.status}`}
              className={`absolute top-1 z-10 flex h-8 items-center overflow-hidden rounded-lg px-2 text-left text-[10px] font-bold text-white ${color}`}
              style={{ left: `${start / days.length * 100}%`, width: `${Math.max(1, end - start + 1) / days.length * 100}%` }}>
              {fmtDay(stay.timelineStart)}–{fmtDay(stay.timelineEnd)} · {BOARDING_STATUS[stay.status] || stay.status}
            </Link>
          </div>
        </div>;
      })}
    </div>
  </section>;
}

function AgendaEntryEditor({ date, time, operatorId, entry, onClose }: { date: string; time: string; operatorId: number | null; entry?: any; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: ops } = useAdminOperators();
  const { data: resources } = useAdminResources();
  const [form, setForm] = useState<any>(() => ({
    kind: entry?.kind || "blocco", title: entry?.title || "", notes: entry?.notes || "",
    date: entry ? romeParts(entry.startAt).day : date, startTime: entry ? romeParts(entry.startAt).time : (time || "09:00"),
    endTime: entry ? romeParts(entry.endAt).time : (time ? `${String((Number(time.slice(0, 2)) + 1) % 24).padStart(2, "0")}:${time.slice(3)}` : "10:00"),
    operatorId: entry?.operatorId ?? operatorId ?? "", resourceId: entry?.resourceId ?? "",
    blocksAvailability: entry?.blocksAvailability ?? true,
  }));
  const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    setErr(null);
    try {
      const body = { ...form, operatorId: form.operatorId ? Number(form.operatorId) : null, resourceId: form.resourceId ? Number(form.resourceId) : null,
        blocksAvailability: form.kind === "blocco" || form.blocksAvailability };
      if (entry) await patch(`/api/admin/agenda-entries/${entry.id}`, body);
      else await post("/api/admin/agenda-entries", body);
      await qc.invalidateQueries({ queryKey: ["agenda-entries"] });
      toast(entry ? "Voce di agenda aggiornata" : "Voce aggiunta all’agenda");
      onClose();
    } catch (e) { setErr(e); }
  };
  return <Modal open onClose={onClose} title={entry ? "Modifica nota o blocco" : "Nota o blocco orario"} wide>
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Tipo"><select className="input" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}><option value="blocco">Blocco orario</option><option value="nota">Nota</option></select></Field>
      <Field label="Titolo"><input className="input" maxLength={120} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
      <Field label="Giorno"><input type="date" className="input" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Dalle"><input type="time" className="input" value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} /></Field>
        <Field label="Alle"><input type="time" className="input" value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} /></Field>
      </div>
      <Field label="Operatore (facoltativo)"><select className="input" value={form.operatorId} onChange={(e) => setForm({ ...form, operatorId: e.target.value })}><option value="">Tutto il salone / nessuno</option>{ops?.filter((o) => o.active).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></Field>
      <Field label="Postazione (facoltativa)"><select className="input" value={form.resourceId} onChange={(e) => setForm({ ...form, resourceId: e.target.value })}><option value="">Nessuna</option>{resources?.filter((x) => x.active).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
      <Field label="Dettagli" className="sm:col-span-2"><textarea className="input min-h-20" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
      {form.kind === "blocco" && <p className="text-xs text-slate-500 sm:col-span-2">Il blocco impedisce l’assegnazione di operatori o postazioni nello stesso intervallo. Senza assegnazione blocca tutto il salone.</p>}
      <div className="sm:col-span-2"><ErrorBox error={err} /></div>
      <div className="flex justify-end gap-2 sm:col-span-2"><button className="btn-ghost" onClick={onClose}>Annulla</button><button className="btn-primary" disabled={!form.title || !form.date || !form.startTime || !form.endTime || form.endTime <= form.startTime} onClick={save}>Salva</button></div>
    </div>
  </Modal>;
}

/** Inserimento manuale dal salone (telefono, WhatsApp, banco). */
export function NewAppointment({ day, time = "", operatorId: defaultOperatorId = null, selfService = false, onCreated, onClose }: { day: string; time?: string; operatorId?: number | null; selfService?: boolean; onCreated?: (id: number) => void; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: me } = useMe();
  const { data: ops } = useAdminOperators();
  const { data: services } = useQuery<any[]>({ queryKey: ["admin-services"], queryFn: () => get("/api/admin/services") });
  const { data: resources } = useAdminResources();
  const [q, setQ] = useState("");
  const { data: customers } = useQuery<any>({ queryKey: ["cust-search", q], queryFn: () => get(`/api/admin/customers?q=${encodeURIComponent(q)}&pageSize=10`), enabled: q.length >= 2 });
  const [cust, setCust] = useState<any>(null);
  const { data: dogs } = useQuery<any[]>({ queryKey: ["cust-dogs", cust?.id], queryFn: () => get(`/api/admin/dogs?ownerId=${cust.id}`), enabled: !!cust });
  const [newCustomer, setNewCustomer] = useState(false);
  const [newDog, setNewDog] = useState(false);
  const [customerForm, setCustomerForm] = useState({ firstName: "", lastName: "", email: "", phone: "" });
  const [dogForm, setDogForm] = useState({ name: "", breed: "", size: "media", species: "cane" });
  const [f, setF] = useState<any>({ dogId: "", serviceId: "", operatorId: defaultOperatorId ? String(defaultOperatorId) : "", resourceId: "", date: day, time, durationMin: "", finalPriceCents: null, adminNotes: "", force: false, notify: true });
  const [err, setErr] = useState<unknown>(null);
  const service = services?.find((s) => String(s.id) === String(f.serviceId));
  const dur = Number(f.durationMin) || service?.durationMin || 60;
  const slots = useQuery<any>({ queryKey: ["slots", f.operatorId, f.date, dur], enabled: !!(f.operatorId && f.date), queryFn: () => get(`/api/admin/slots?operatorId=${f.operatorId}&date=${f.date}&durationMin=${dur}`) });
  const completeCreate = (id: number) => {
    toast("Appuntamento inserito");
    qc.invalidateQueries({ queryKey: ["agenda"] });
    onCreated?.(id);
    onClose();
  };
  const compatibleOps = useMemo(() => (ops || []).filter((o) => o.active && (!service || o.serviceIds.includes(service.id))), [ops, service]);

  const createCustomer = async () => {
    setErr(null);
    try {
      const created = await post<any>("/api/admin/customers", { ...customerForm, consentPrivacy: false, consentMarketing: false, commEmail: true, commWhatsapp: false, active: true, sendInvite: false });
      setCust(created); setNewCustomer(false); setQ("");
      await qc.invalidateQueries({ queryKey: ["cust-search"] });
      toast("Cliente aggiunto all’anagrafica");
    } catch (e) { setErr(e); }
  };
  const createDog = async () => {
    if (!cust) return;
    setErr(null);
    try {
      const created = await post<any>(`/api/admin/customers/${cust.id}/dogs`, { ...dogForm, weightKg: null });
      setF((x: any) => ({ ...x, dogId: String(created.id) }));
      setNewDog(false);
      await qc.invalidateQueries({ queryKey: ["cust-dogs", cust.id] });
      toast("Cane aggiunto alla scheda cliente");
    } catch (e) { setErr(e); }
  };

  const submit = async () => {
    setErr(null);
    try {
      const created = await post<any>("/api/admin/appointments", { customerId: cust.id, dogId: Number(f.dogId), serviceId: Number(f.serviceId), operatorId: f.operatorId ? Number(f.operatorId) : null, resourceId: f.resourceId ? Number(f.resourceId) : null, date: f.date, time: f.time, durationMin: f.durationMin ? Number(f.durationMin) : undefined, finalPriceCents: f.finalPriceCents, adminNotes: f.adminNotes || null, force: f.force || undefined, notify: f.notify });
      completeCreate(created.id);
    } catch (e) { setErr(e); }
  };
  return (
    <Modal open onClose={onClose} title="Nuovo appuntamento" wide>
      <div className="space-y-4">
        {!cust ? (
          <div className="space-y-3">
            <Field label="Cerca cliente esistente"><input className="input" autoFocus value={q} onChange={(e) => setQ(e.target.value)} />
              <div className="mt-2 space-y-1">{customers?.rows?.map((c: any) => <button key={c.id} className="block min-h-11 w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-brand-sky" onClick={() => setCust(c)}><b>{c.lastName} {c.firstName}</b> · {c.phone || c.email} · {c.dogs || "nessun cane"}</button>)}</div>
            </Field>
            {can(me ?? null, "clienti_edit") && <button className="btn-outline min-h-11" onClick={() => setNewCustomer(!newCustomer)}>{newCustomer ? "Annulla creazione cliente" : "Crea nuovo cliente"}</button>}
            {newCustomer && <div className="grid gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-2">
              <Field label="Nome"><input className="input" value={customerForm.firstName} onChange={(e) => setCustomerForm({ ...customerForm, firstName: e.target.value })} /></Field>
              <Field label="Cognome"><input className="input" value={customerForm.lastName} onChange={(e) => setCustomerForm({ ...customerForm, lastName: e.target.value })} /></Field>
              <Field label="Email"><input type="email" className="input" value={customerForm.email} onChange={(e) => setCustomerForm({ ...customerForm, email: e.target.value })} /></Field>
              <Field label="Telefono"><input type="tel" className="input" value={customerForm.phone} onChange={(e) => setCustomerForm({ ...customerForm, phone: e.target.value })} /></Field>
              <button className="btn-primary min-h-11 sm:col-span-2" disabled={!customerForm.firstName || !customerForm.lastName || !customerForm.email} onClick={createCustomer}>Salva cliente senza inviare inviti</button>
              <p className="text-xs text-slate-500 sm:col-span-2">Il cliente viene salvato nell’anagrafica. Nessuna email di invito viene inviata.</p>
            </div>}
            {can(me ?? null, "cani_edit") && <p className="text-xs text-slate-500">Se il cliente non è presente, prima aggiungilo all’anagrafica per associare correttamente il cane.</p>}
            <ErrorBox error={err} />
          </div>
        ) : (
          <>
            <p className="text-sm">Cliente: <b>{cust.firstName} {cust.lastName}</b> <button className="ml-2 text-brand-blue underline" onClick={() => { setCust(null); setF({ ...f, dogId: "" }); }}>cambia</button></p>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Cane"><select className="input" value={f.dogId} onChange={(e) => setF({ ...f, dogId: e.target.value })}><option value="">—</option>{dogs?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
              <Field label="Servizio"><select className="input" value={f.serviceId} onChange={(e) => {
                const next = services?.find((s) => String(s.id) === e.target.value);
                const stillCompatible = next && ops?.some((o) => String(o.id) === String(f.operatorId) && o.active && o.serviceIds.includes(next.id));
                setF({ ...f, serviceId: e.target.value, operatorId: stillCompatible ? f.operatorId : "" });
              }}><option value="">—</option>{services?.filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
              <Field label="Operatore"><select className="input" value={f.operatorId} onChange={(e) => setF({ ...f, operatorId: e.target.value, time: "" })}><option value="">—</option>{compatibleOps.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></Field>
              <Field label="Data"><input type="date" className="input" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value, time: "" })} /></Field>
              <Field label="Ora"><input type="time" className="input" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></Field>
              <Field label="Durata (min)" hint={`Predefinita: ${service?.durationMin ?? "—"} min (varia con taglia/supplementi)`}><input type="number" className="input" value={f.durationMin} onChange={(e) => setF({ ...f, durationMin: e.target.value })} /></Field>
              <Field label="Prezzo"><MoneyInput value={f.finalPriceCents} onChange={(v) => setF({ ...f, finalPriceCents: v })} /></Field>
              <Field label="Note interne" className="sm:col-span-2"><input className="input" value={f.adminNotes} onChange={(e) => setF({ ...f, adminNotes: e.target.value })} /></Field>
            </div>
            {can(me ?? null, "cani_edit") && <button className="btn-outline min-h-11" onClick={() => setNewDog(!newDog)}>{newDog ? "Annulla" : "Aggiungi un cane a questa scheda"}</button>}
            {newDog && <div className="grid gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-2">
              <Field label="Nome del cane"><input className="input" value={dogForm.name} onChange={(e) => setDogForm({ ...dogForm, name: e.target.value })} /></Field>
              <Field label="Razza"><input className="input" value={dogForm.breed} onChange={(e) => setDogForm({ ...dogForm, breed: e.target.value })} /></Field>
              <Field label="Taglia"><select className="input" value={dogForm.size} onChange={(e) => setDogForm({ ...dogForm, size: e.target.value })}>{["mini", "piccola", "media", "grande", "gigante"].map((v) => <option key={v} value={v}>{v}</option>)}</select></Field>
              <Field label="Specie"><select className="input" value={dogForm.species} onChange={(e) => setDogForm({ ...dogForm, species: e.target.value })}><option value="cane">Cane</option><option value="gatto">Gatto</option></select></Field>
              <button className="btn-primary min-h-11 sm:col-span-2" disabled={!dogForm.name} onClick={createDog}>Salva cane</button>
            </div>}
            {f.operatorId && f.date && (
              <div><p className="label">Orari liberi</p>
                <div className="flex flex-wrap gap-1">{(slots.data?.[f.operatorId] || []).map((t: string) => <button key={t} onClick={() => setF({ ...f, time: t })} className={`rounded-lg border px-2 py-1 text-xs font-bold ${f.time === t ? "border-brand-turquoise bg-brand-turquoise text-white" : "border-slate-200"}`}>{t}</button>)}
                  {slots.data && !(slots.data[f.operatorId] || []).length && <span className="text-sm text-slate-500">Nessuno slot libero in turno.</span>}</div>
              </div>
            )}
            <Field label="Postazione (facoltativa)" hint={selfService ? "Per registrare una prestazione Self-Service, scegli una postazione attiva." : "Sceglila quando la prestazione richiede una postazione specifica."}>
              <select className="input" value={f.resourceId} onChange={(e) => setF({ ...f, resourceId: e.target.value })}><option value="">—</option>{resources?.filter((x) => x.active).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
            </Field>
            <Check checked={f.notify} onChange={(v) => setF({ ...f, notify: v })} label="Invia conferma al cliente" />
            {me?.role === "admin" && <Check checked={f.force} onChange={(v) => setF({ ...f, force: v })} label="Autorizza sovrapposizione / fuori turno" />}
            <ErrorBox error={err} />
            <button className="btn-primary min-h-11" disabled={!f.dogId || !f.serviceId || (!selfService && !f.operatorId) || (selfService && !f.resourceId) || !f.time} onClick={submit}>Inserisci {selfService ? "self-service" : "appuntamento"}</button>
          </>
        )}
      </div>
    </Modal>
  );
}

export function Requests() {
  const params = new URLSearchParams(window.location.search);
  const [status, setStatus] = useState("aperte");
  const [open, setOpen] = useState<number | null>(params.get("id") ? Number(params.get("id")) : null);
  const { data, isLoading } = useQuery<any[]>({ queryKey: ["requests", status], queryFn: () => get(`/api/admin/requests?status=${status}`), enabled: status !== "storico", refetchInterval: 30_000 });
  return (
    <div>
      <PageTitle title="Richieste di prenotazione" subtitle="Solo clienti registrati. Nessuna richiesta diventa definitiva senza la tua conferma." />
      <Tabs value={status} onChange={setStatus} items={[{ value: "aperte", label: "Da gestire" }, { value: "confermata", label: "Confermate" }, { value: "rifiutata", label: "Rifiutate" }, { value: "storico", label: "Annullamenti e assenze" }]} />
      {status === "storico" ? <Cancellations onOpen={setOpen} /> : isLoading ? <Spinner /> : !data?.length ? <Empty>Nessuna richiesta.</Empty> : (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
          <table className="table-dp"><thead><tr><th>Quando</th><th>Cliente</th><th>Cane</th><th>Servizio</th><th>Operatore</th><th>Stato</th><th>Ricevuta</th></tr></thead>
            <tbody>{data.map((a) => (
              <tr key={a.id} className="cursor-pointer hover:bg-brand-sky" onClick={() => setOpen(a.id)}>
                <td className="font-bold">{fmtDateTime(a.startAt)}</td><td>{a.customerName}</td><td>{a.dogName}{a.dogAggressive ? " ⚠" : ""}</td><td>{a.serviceName}</td><td>{a.operatorName || "—"}</td>
                <td><StatusBadge status={a.status} />{a.changeRequest && <span className="badge ml-1 bg-amber-100 text-amber-800">richiesta cliente</span>}</td><td className="text-xs text-slate-500">{fmtDateTime(a.createdAt)}</td>
              </tr>
            ))}</tbody></table>
        </div>
      )}
      <AppointmentDetail id={open} onClose={() => setOpen(null)} />
    </div>
  );
}

function Cancellations({ onOpen }: { onOpen: (id: number) => void }) {
  const [from, setFrom] = useState(addDaysISO(todayISO(), -30));
  const [to, setTo] = useState(addDaysISO(todayISO(), 60));
  const { data, isLoading } = useQuery<any[]>({ queryKey: ["cancellations", from, to], queryFn: () => get(`/api/admin/cancellations?from=${from}&to=${to}`) });
  return (
    <div>
      <div className="mb-3 flex gap-2"><input type="date" className="input w-40" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="Dal" /><input type="date" className="input w-40" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Al" /></div>
      {isLoading ? <Spinner /> : !data?.length ? <Empty>Nessun annullamento o assenza nel periodo.</Empty> : (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
          <table className="table-dp"><thead><tr><th>Appuntamento</th><th>Cliente</th><th>Cane</th><th>Stato</th><th>Motivo</th><th>Da</th></tr></thead>
            <tbody>{data.map((a) => (
              <tr key={a.id} className="cursor-pointer hover:bg-brand-sky" onClick={() => onOpen(a.id)}>
                <td className="font-bold">{fmtDateTime(a.startAt)}</td><td>{a.customerName}</td><td>{a.dogName}</td><td><StatusBadge status={a.status} /></td>
                <td>{a.cancelReason || "—"}{a.lateCancel && <span className="badge ml-1 bg-amber-100 text-amber-800">oltre il termine</span>}</td><td className="text-xs">{a.cancelledBy || "—"}{a.cancelledAt && <span className="block text-slate-500">{fmtDateTime(a.cancelledAt)}</span>}</td>
              </tr>
            ))}</tbody></table>
        </div>
      )}
    </div>
  );
}
