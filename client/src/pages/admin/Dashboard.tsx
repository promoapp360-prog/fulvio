import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Inbox, CalendarDays, Wallet, Droplets, Home, ShoppingCart, Boxes, Users, Clock } from "lucide-react";
import { PageTitle, Spinner, Empty, StatusBadge, useToast } from "@/components/ui";
import { get, post } from "@/lib/api";
import { useMe, can } from "@/lib/auth";
import { fmtTime } from "@/lib/format";
import { euro } from "@shared/constants";

export default function Dashboard() {
  const { data: me } = useMe();
  const toast = useToast();
  const { data, isLoading } = useQuery<any>({ queryKey: ["dashboard"], queryFn: () => get("/api/admin/dashboard") });
  if (isLoading) return <Spinner />;
  const c = data?.counts || {};
  const tiles = [
    { label: "Appuntamenti di oggi", value: c.today_apps, href: "/admin/agenda", icon: CalendarDays, perm: "agenda_view" },
    { label: "Richieste da confermare", value: c.pending, href: "/admin/richieste", icon: Inbox, perm: "richieste", hot: c.pending > 0 },
    { label: "Modifiche richieste", value: c.changes, href: "/admin/richieste", icon: Inbox, perm: "richieste", hot: c.changes > 0 },
    { label: "In attesa di pagamento", value: c.awaiting_payment, href: "/admin/richieste", icon: Wallet, perm: "richieste" },
    { label: "Annullati / assenze (mese)", value: `${c.month_cancelled ?? 0} / ${c.month_noshow ?? 0}`, href: "/admin/richieste", icon: Inbox, perm: "richieste" },
    { label: "Incassi di oggi", value: euro(c.today_cents), href: "/admin/pagamenti", icon: Wallet, perm: "incassi" },
    { label: "Incassi del mese", value: euro(c.month_cents), href: "/admin/statistiche", icon: Wallet, perm: "incassi" },
    { label: "Di cui self-service oggi", value: euro(c.today_selfservice), href: "/admin/self-service", icon: Droplets, perm: "incassi" },
    { label: "Bonifici da verificare", value: c.pending_transfers_count, href: "/admin/pagamenti", icon: Wallet, perm: "incassi", hot: c.pending_transfers_count > 0 },
    { label: "Da incassare", value: euro(c.outstanding_cents), href: "/admin/pagamenti", icon: Wallet, perm: "incassi" },
    { label: "Richieste pensione", value: c.boarding, href: "/admin/pensione", icon: Home, perm: "pensione", hot: c.boarding > 0 },
    { label: "Ordini da evadere", value: c.orders, href: "/admin/ordini", icon: ShoppingCart, perm: "shop" },
    { label: "Prodotti sotto scorta", value: c.low_stock, href: "/admin/magazzino", icon: Boxes, perm: "magazzino", hot: c.low_stock > 0 },
    { label: "Clienti", value: c.customers, href: "/admin/clienti", icon: Users, perm: "clienti" },
    { label: "Email non consegnate", value: c.failed_emails, href: "/admin/comunicazioni", icon: Inbox, perm: "marketing", hot: c.failed_emails > 0 },
  ].filter((t) => can(me ?? null, t.perm));
  return (
    <div>
      <PageTitle title={`Buongiorno ${me?.firstName}!`} subtitle="Situazione di oggi">
        {me?.role === "operator" && <button className="btn-primary btn-sm" onClick={async () => { try { const r = await post("/api/admin/worklogs/clock"); toast(r.action === "entrata" ? `Entrata registrata alle ${r.log.clockIn}` : `Uscita registrata alle ${r.log.clockOut}`); } catch (e: any) { toast(e.message, "err"); } }}><Clock size={14} /> Timbra entrata/uscita</button>}
      </PageTitle>
      {me?.role !== "operator" && <details className="mb-4 rounded-2xl border bg-white p-4">
        <summary className="cursor-pointer font-bold">Guida rapida: da dove iniziare</summary>
        <ul className="mt-3 space-y-3 text-sm">
          {can(me ?? null, "richieste") && <li><Link className="font-bold underline" href="/admin/richieste">Richieste prenotazioni</Link>: leggi i dettagli e conferma o proponi una variazione. L’Agenda mostra gli impegni del giorno.</li>}
          {can(me ?? null, "pagamenti") && <li><Link className="font-bold underline" href="/admin/pagamenti">Incassi e sospesi</Link>: apri Da incassare e premi Incassa sulla riga del cliente. Se hai già registrato il pagamento usa Già registrato: non devi incassarlo due volte.</li>}
          {can(me ?? null, "clienti") && <li><Link className="font-bold underline" href="/admin/cani">Schede animali</Link>: apri Storico per appuntamenti, soggiorni e relativi incassi.</li>}
          {can(me ?? null, "impostazioni") && <li><Link className="font-bold underline" href="/admin/servizi">Gestione prestazioni e listino</Link>: modifica nome, descrizione, prezzi e durata. Usa ↑ e ↓ per spostare una prestazione nella categoria; in Categorie cambi l’ordine dei gruppi.</li>}
        </ul>
      </details>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {tiles.map((t) => (
          <Link key={t.label} href={t.href} className={`card flex items-center gap-3 transition hover:-translate-y-0.5 ${t.hot ? "ring-2 ring-amber-400" : ""}`}>
            <t.icon className="text-brand-turquoise" /><div><p className="text-xs font-bold uppercase text-slate-500">{t.label}</p><p className="text-2xl font-extrabold text-brand-navy">{t.value ?? 0}</p></div>
          </Link>
        ))}
      </div>
      <h2 className="mb-3 mt-8 flex items-center gap-2 text-xl font-bold"><CalendarDays size={20} /> Appuntamenti di oggi</h2>
      {!data?.today?.length ? <Empty>Nessun appuntamento oggi.</Empty> : (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
          <table className="table-dp"><thead><tr><th>Ora</th><th>Operatore</th><th>Cane</th><th>Servizio</th><th>Stato</th></tr></thead>
            <tbody>{data.today.map((a: any) => <tr key={a.id}><td className="font-bold">{fmtTime(a.start_at)}–{fmtTime(a.end_at)}</td><td><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full" style={{ background: a.color }} />{a.operator}</td><td>{a.dog}</td><td>{a.service}</td><td><StatusBadge status={a.status} /></td></tr>)}</tbody></table>
        </div>
      )}
    </div>
  );
}
