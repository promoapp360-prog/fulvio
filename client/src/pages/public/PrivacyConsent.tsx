import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { ErrorBox, Field, Spinner } from "@/components/ui";
import { get, post } from "@/lib/api";

export default function PrivacyConsentPage({ token }: { token: string }) {
  const [acknowledged, setAcknowledged] = useState(false);
  const [marketing, setMarketing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<unknown>(null);
  const { data, isLoading, error: loadError, refetch } = useQuery<any>({
    queryKey: ["privacy-consent-link", token], queryFn: () => get(`/api/public/privacy-consent/${encodeURIComponent(token)}`),
    retry: false, refetchOnWindowFocus: false,
  });
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setError(null); setBusy(true);
    try {
      await post(`/api/public/privacy-consent/${encodeURIComponent(token)}`, { privacyAcknowledged: acknowledged, marketingConsent: marketing });
      setMessage("Presa visione registrata. Grazie."); await refetch();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  const revokeMarketing = async () => {
    setError(null); setBusy(true);
    try {
      await post(`/api/public/privacy-consent/${encodeURIComponent(token)}/revoke-marketing`, {});
      setMessage("La scelta marketing è stata revocata."); await refetch();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  if (isLoading) return <div className="mx-auto max-w-2xl px-4 py-16"><Spinner /></div>;
  if (loadError || !data?.valid) return <main className="mx-auto max-w-2xl px-4 py-12"><div className="card space-y-3"><h1 className="text-2xl font-extrabold text-brand-navy">Link non disponibile</h1><p className="text-slate-600">Il collegamento è scaduto, revocato o non valido. Contatta Dog’s Planet per ricevere un nuovo link.</p><Link href="/privacy-policy" className="text-brand-blue underline">Leggi l’informativa privacy</Link><ErrorBox error={loadError} /></div></main>;

  return <main className="mx-auto max-w-2xl px-4 py-8 sm:py-12">
    <div className="card space-y-5">
      <div><p className="text-sm font-bold uppercase tracking-wide text-brand-turquoise">Dog’s Planet</p><h1 className="mt-1 text-2xl font-extrabold text-brand-navy sm:text-3xl">Informativa privacy e preferenze</h1><p className="mt-2 text-sm text-slate-600">Versione informativa: {data.version}</p></div>
      <p className="text-slate-700">Apri e leggi l’informativa completa prima di registrare la presa visione.</p>
      <a className="btn-outline min-h-11" href={data.policyUrl}>Leggi l’informativa privacy</a>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Presa visione *">
          <label className="flex min-h-12 items-start gap-3 rounded-xl border border-slate-200 p-3 text-sm">
            <input className="mt-1 h-5 w-5 shrink-0" type="checkbox" required checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} />
            <span>Dichiaro di aver preso visione dell’informativa privacy. Questa è una presa visione, non un consenso obbligatorio al trattamento necessario.</span>
          </label>
        </Field>
        {data.marketingStatus === "concesso" ? <div className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900">Il consenso marketing risulta attivo. Puoi revocarlo separatamente in qualsiasi momento.</div> : (
          <label className="flex min-h-12 items-start gap-3 rounded-xl border border-slate-200 p-3 text-sm">
            <input className="mt-1 h-5 w-5 shrink-0" type="checkbox" checked={marketing} onChange={(e) => setMarketing(e.target.checked)} />
            <span>Acconsento facoltativamente a ricevere comunicazioni promozionali. La scelta non è necessaria per la presa visione.</span>
          </label>
        )}
        <ErrorBox error={error} />
        {message && <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900">{message}</p>}
        <button className="btn-primary min-h-12 w-full sm:w-auto" disabled={busy || !acknowledged}>{busy ? "Salvo…" : "Registra la presa visione"}</button>
      </form>
      {data.marketingStatus === "concesso" && <button type="button" disabled={busy} onClick={() => void revokeMarketing()} className="btn-outline min-h-11">Revoca consenso marketing</button>}
    </div>
  </main>;
}
