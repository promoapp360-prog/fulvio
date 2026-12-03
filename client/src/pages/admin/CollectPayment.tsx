import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Modal, Field, MoneyInput, ErrorBox, useToast } from "@/components/ui";
import { get, post } from "@/lib/api";
import { todayISO, fmtDateTime } from "@/lib/format";
import { euro, PAYMENT_METHODS } from "@shared/constants";

export type CollectionTarget = {
  appointmentId?: number; orderId?: number; boardingId?: number;
  label: string; remainingCents: number;
};

/** Incasso sempre collegato al documento scelto, mai un movimento generico. */
export default function CollectPayment({ target, onClose, onDone }: {
  target: CollectionTarget; onClose: () => void; onDone?: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [amount, setAmount] = useState<number | null>(target.remainingCents);
  const [method, setMethod] = useState("contanti");
  const [paidDate, setPaidDate] = useState(todayISO());
  const [note, setNote] = useState("");
  const [methodLabel, setMethodLabel] = useState("");
  const [linkExisting, setLinkExisting] = useState(false);
  const [paymentId, setPaymentId] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [findPaymentId, setFindPaymentId] = useState("");
  const targetQuery = target.appointmentId ? `appointmentId=${target.appointmentId}` : `boardingId=${target.boardingId}`;
  const { data: candidates, isLoading, error: candidatesError } = useQuery<any[]>({
    queryKey: ["unlinked-payments", targetQuery, findPaymentId],
    queryFn: () => get(`/api/admin/unlinked-payments?${targetQuery}${findPaymentId ? `&paymentId=${encodeURIComponent(findPaymentId)}` : ""}`),
    enabled: linkExisting && !target.orderId,
  });
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (saving.current) return;
    saving.current = true; setBusy(true); setError(null);
    try {
      if (linkExisting) {
        await post(`/api/admin/payments/${paymentId}/link`, {
          ...(target.appointmentId ? { appointmentId: target.appointmentId } : { boardingId: target.boardingId }), confirmed,
        });
      } else await post("/api/admin/payments", {
        appointmentId: target.appointmentId ?? null, orderId: target.orderId ?? null,
        boardingId: target.boardingId ?? null,
        amountCents: amount, method, methodLabel: methodLabel || null, paidDate, note,
        kind: amount === target.remainingCents ? "saldo" : "parziale",
        reason: target.label, enforceOutstanding: true,
      });
      await qc.invalidateQueries();
      toast(linkExisting ? "Incasso già registrato collegato, senza duplicarlo" : method === "bonifico" ? "Bonifico in attesa di verifica: il sospeso resta aperto fino all’accredito" : "Incasso collegato registrato");
      onDone?.(); onClose();
    } catch (err) { setError(err); await qc.invalidateQueries(); }
    finally { saving.current = false; setBusy(false); }
  }
  return <Modal open onClose={() => !busy && onClose()} title="Incassa il sospeso">
    <form onSubmit={save} className="space-y-4">
      <p className="rounded-xl bg-brand-sky p-3"><b>{target.label}</b><br />Residuo: {euro(target.remainingCents)}</p>
      {!target.orderId && <div className="flex flex-wrap gap-2"><button type="button" className={!linkExisting ? "btn-primary min-h-11" : "btn-outline min-h-11"} disabled={busy} onClick={() => setLinkExisting(false)}>Nuovo incasso</button><button type="button" className={linkExisting ? "btn-primary min-h-11" : "btn-outline min-h-11"} disabled={busy} onClick={() => setLinkExisting(true)}>Già registrato</button></div>}
      {linkExisting ? <>
        <p className="text-sm text-slate-600">Hai già registrato il denaro senza collegarlo? Scegli il movimento corretto: non ne verrà creato un secondo. Sono proposti solo incassi liberi del cliente o senza cliente, non superiori al residuo.</p>
        <ErrorBox error={candidatesError} />
        <Field label="Cerca per numero movimento (facoltativo)" hint="Per un incasso più vecchio, copia il suo numero dalla tabella dei movimenti."><input className="input min-h-11" type="number" min={1} step={1} inputMode="numeric" value={findPaymentId} onChange={e => { setFindPaymentId(e.target.value); setPaymentId(""); setConfirmed(false); }} /></Field>
        <Field label="Incasso già ricevuto"><select className="input min-h-11" required value={paymentId} onChange={e => { setPaymentId(e.target.value); setConfirmed(false); }}><option value="">{isLoading ? "Caricamento…" : "Scegli il movimento"}</option>{candidates?.map(p => <option key={p.id} value={p.id}>#{p.id} · {p.paidAt ? fmtDateTime(p.paidAt) : ""} · {euro(p.amountCents)} · {PAYMENT_METHODS[p.method as keyof typeof PAYMENT_METHODS]} · {p.reason || p.note || "Senza causale"}{!p.customerId ? " · cliente non indicato" : ""}</option>)}</select></Field>
        {!isLoading && !candidates?.length && !candidatesError && <p className="text-sm">Nessun movimento collegabile tra i 100 incassi liberi più recenti. Controlla cliente, importo e stato nei movimenti; non registrare di nuovo denaro già ricevuto.</p>}
        <label className="flex min-h-11 items-start gap-3 rounded-xl border p-3 text-sm"><input className="mt-1" type="checkbox" required checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />Confermo che il movimento selezionato riguarda proprio questo cliente e questa attività.</label>
        <ErrorBox error={error} />
        <button className="btn-primary min-h-11 w-full" disabled={busy || !paymentId || !confirmed}>{busy ? "Collego…" : "Collega senza duplicare l’incasso"}</button>
      </> : <>
      <p className="text-sm text-slate-600">Il movimento sarà collegato automaticamente. Un saldo completo rimuove la voce dai sospesi; un incasso parziale ne riduce il residuo.</p>
      <Field label="Importo ricevuto"><MoneyInput value={amount} onChange={setAmount} /></Field>
      <Field label="Metodo"><select className="input min-h-11" value={method} onChange={e => setMethod(e.target.value)}>
        {Object.entries(PAYMENT_METHODS).filter(([key]) => key !== "online").map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select></Field>
      {method === "altro" && <Field label="Specifica metodo"><input className="input" required maxLength={60} value={methodLabel} onChange={e => setMethodLabel(e.target.value)} /></Field>}
      <Field label="Data incasso"><input className="input" required type="date" value={paidDate} onChange={e => setPaidDate(e.target.value)} /></Field>
      <Field label="Note facoltative"><textarea className="input" maxLength={1000} value={note} onChange={e => setNote(e.target.value)} /></Field>
      {method === "bonifico" && <p className="text-sm text-amber-800">Il bonifico non è denaro incassato finché non verifichi l’accredito da Incassi e sospesi.</p>}
      <ErrorBox error={error} />
      <button className="btn-primary min-h-11 w-full" disabled={busy || !amount || amount < 1 || amount > target.remainingCents}>{busy ? "Registro…" : "Conferma incasso"}</button>
      </>}
    </form>
  </Modal>;
}
