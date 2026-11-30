# Gestione economica, acquisti e privacy

## Funzioni riutilizzate

Prima dell'intervento erano già presenti il catalogo di categorie e prestazioni,
varianti per taglia, regole prezzo, turni/operatori, ordini, magazzino, pagamenti,
liquidazioni e registri di contabilità. Il listino pubblico e le prestazioni
richiedibili leggono la stessa fonte dati: non è stato creato un secondo
catalogo. La gestione fornitori e il registro dei contatti privacy erano già
presenti; sono stati estesi dove mancavano campi o flussi.

## Gestione economica

La nuova area Admin **Gestione economica** aggiunge prima nota, riepilogo,
filtri (intervallo, canale, categoria, metodo, prestazione, operatore e testo),
spese/scadenze, acquisti fornitori, costi per operatore e fornitore, ricorrenze
manuali e download CSV, XLSX e PDF.

- Gli acquisti registrano documento, fornitore, prodotti/varianti, quantità,
  costo unitario e trasporto. Aggiornamento scorte, movimenti magazzino,
  dettaglio documento e idempotenza sono nella stessa transazione.
- Le spese manuali supportano categorie libere, stato, scadenza, metodo, fornitore
  o operatore e allegato facoltativo. I documenti caricati non hanno URL
  pubblico; lettura e modifica richiedono Admin.
- Le ricorrenze sono generate su richiesta dall'Admin, una volta sola per
  occorrenza. Non è stato aggiunto un processo schedulato sempre attivo.
- I costi di prodotto e variante sono riservati all'Admin. Ogni riga di vendita
  salva lo snapshot del costo noto in quel momento; margini storici privi di
  snapshot non vengono stimati.
- I profili di costo operatore sono riferimenti informativi, con calcolo
  automatico disattivato. Non modificano le liquidazioni già esistenti.
- Gli operatori non possono leggere tariffe, compensi, pagamenti, statistiche
  economiche o liquidazioni. I ruoli manager mantengono i permessi già
  configurati, ma non ottengono accesso ai profili di costo riservati all'Admin.
- La prima nota è un riepilogo gestionale, non è contabilità fiscale, fattura,
  registratore telematico o cedolino. Incassi, rimborsi e scadenze seguono le
  definizioni condivise in [accounting.md](accounting.md).

## Importazioni e link privacy

L'importazione CSV/XLSX non collega automaticamente una persona a un account
per somiglianza, email o telefono. Senza un identificativo esterno e una fonte
coerenti, i possibili conflitti restano da verificare manualmente. Dichiarazioni
di consenso presenti nei file importati non sono considerate prova: vengono
registrate come da verificare e non attivano marketing.

Per un contatto si può generare un link personale con QR, consultare lo storico,
revocare il link o consentire la revoca del marketing. Il token è conservato
solo come hash; la pagina pubblica non restituisce nome, email o telefono. La
presa visione dell'informativa e il consenso marketing sono azioni separate. Il
link può essere creato solo se la pagina privacy è pubblicata; prima della
produzione il titolare deve convalidare il testo legale e i fatti tecnici
mancanti.

## Migrazioni e servizi

Le migrazioni additive `0021_economic_dashboard_and_privacy_links.sql`,
`0022_expenses_idempotency_payload.sql`, `0023_recurring_expenses.sql` e
`0024_supplier_categories_operator_extras.sql` sono state applicate
esclusivamente al PostgreSQL di sviluppo. Il controllo ha trovato 65 tabelle e
821 colonne presenti. Nessun DDL è stato applicato al database di produzione.

Non sono stati collegati provider nuovi, avviati pagamenti, inviati messaggi o
modificati DNS. Gli allegati riutilizzano il servizio di storage già previsto
dall'applicazione; si applicano i limiti e le eventuali quote già configurate.

## Email aziendale: inoltro a Gmail

La procedura operativa, compresi i parametri Aruba attuali e il cambiamento
annunciato da Google per Gmail web, è in [email-gmail.md](email-gmail.md).
Nessuna password o credenziale va salvata in questo documento.
