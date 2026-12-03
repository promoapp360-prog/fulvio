# Esiti dei test – Dog's Planet

## Correzioni richieste dal salone — 03/12/2026

- TypeScript, build produzione e 141 test unitari superati.
- `tests/catalog-save.integration.ts`: API reali con categoria e prestazioni
  sintetiche; modifica descrizione, prezzo, varianti e durata; riordino atomico
  con stessa sequenza su catalogo pubblico e prenotazioni; disattivazione e
  input errati senza modifiche parziali. Cleanup e impronta catalogo verificati.
- `tests/accounting.integration.ts`: passati i controlli di riconciliazione,
  stock, bonifici, permessi ed export già presenti. Aggiunti e superati:
  recupero di un incasso generico storico per numero movimento, associazione
  esplicita alla pensione senza creare movimenti, rifiuto di doppia associazione,
  riduzione del residuo, saldo e rimozione dai sospesi, rifiuto di sovraincasso,
  due saldi concorrenti con un solo inserimento, storico comprensivo di pensione
  pagata e appuntamenti confermati, compatibilità dello storico completati.
  Eseguiti solo su fixture di sviluppo, ripulite senza alterare i record precedenti.
- Le nuove informazioni facoltative di prenotazione sono validate dallo schema
  server e composte in note leggibili: scala 1–10, richieste particolari e
  parassiti. Nessuna creazione automatica di servizi, prezzi o nuovi consensi.
- Schema effettivo verificato: 65 tabelle e 821 colonne; nessuna nuova tabella.
  Migrazioni 0025–0026 editoriali per corto/stripping e archiviazione prudente
  delle sole categorie obsolete rimaste vuote, senza cambiare ID, slug,
  importi o durate. Verificato catalogo con 15 prestazioni uniche.
- Controllate in anteprima le pagine pubbliche Listino su smartphone (390 px)
  e Toelettatura su desktop (1440 px); nessun errore nella console di cattura.
  Al primo accesso il banner cookie copre una parte della pagina: non è stato
  disattivato né alterato per ottenere gli screenshot.
- Non eseguiti in questa revisione: collaudo interattivo autenticato in browser,
  un nuovo invio reale di prenotazione/email/push, operazioni Stripe/PayPal,
  pubblicazione o modifiche al database di produzione. I controlli di incasso
  e storico sono passati attraverso le API reali, non una simulazione di UI.
- Nuovo testo Self-Service e valori verificati del contatore recensioni ancora
  da fornire dal salone. Nessuna statistica Google inventata e nessun nuovo
  servizio a pagamento abilitato. Guida operativa: [guida-rapida-fulvio.md](guida-rapida-fulvio.md).

## Terzo macro-blocco: catalogo, economia e privacy — 30/11/2026

- Riuso verificato: categorie/prestazioni, regole per taglia e mantello,
  varianti, prezzi e durata erano già amministrabili e alimentavano sia il sito
  sia le richieste. `tests/catalog-save.integration.ts` ha creato una categoria
  e una prestazione sintetiche, modificato prezzi/durate/varianti e verificato
  che pubblico e prenotazioni leggessero la stessa fonte; la fixture è stata
  rimossa e l'impronta del catalogo ripristinata.
- Aggiunti: gestione economica e prima nota, spese e ricorrenze manuali,
  acquisti fornitori atomici, snapshot costi prodotti/varianti, profili
  informativi operatori con calcolo automatico disattivato, filtri ed export
  CSV/XLSX/PDF, allegati privati e link/QR privacy con importazione prudente.
  Dettagli in [economic-management.md](economic-management.md).
- `tests/economy-privacy.integration.ts`: creazione rapida e comparsa in agenda,
  spesa e acquisto idempotenti, stock e costo snapshot, ricorrenze duplicate
  bloccate, costi operatore senza automatismi, import CSV/XLSX senza merge o
  consenso inventato, QR privo di PII, presa visione separata dal marketing e
  revoca. Export CSV/XLSX/PDF. Fixture eliminate con confronto delle impronte.
- `tests/agenda-workflow.integration.ts`: note e blocchi, fasi multi-operatore,
  competenze, conflitti, pensione multi-giorno, capienza e chiusura idempotente.
- `tests/accounting.integration.ts`: vendita mista, stock, acconti/saldi,
  rimborsi, pagamenti in attesa, riconciliazione Dashboard/Pagamenti/Statistiche,
  ricerca ed export. Fixture eliminate.
- Nello stesso collaudo, con 2.500 movimenti sintetici: pagina pagamenti da 50
  righe (29,6 KB) con mediana 515 ms; ricerca filtrata con mediana 267 ms;
  RSS del processo osservata da 356 a 491 MB. È una singola misura, non una
  garanzia o prova che ogni lentezza del gestionale sia risolta.
- Controlli dei permessi: l'operatore non legge statistiche, incassi, scadenze,
  liquidazioni o profili costo; le risposte su ore/operatori non espongono
  tariffe o compensi. API verificata, non solo interfaccia.
- Matrice degli scenari richiesti:

  | # | Scenario | Esito |
  |---|---|---|
  | 1–2 | Creazione rapida Admin e presenza nell'agenda del giorno | Superato via API |
  | 3 | Note e blocchi di agenda | Superato via API |
  | 4–5 | Lavorazioni multi-operatore e controllo competenze | Superato via API |
  | 6–7 | Soggiorno multi-giorno, capienza e chiusura | Superato via API |
  | 8–10 | Vendita mista, magazzino e acconti/saldi | Superato via API/DB |
  | 11–13 | Spese fornitori, profili costi e prima nota | Superato via API/DB |
  | 14 | Totali coerenti fra Dashboard, Pagamenti e Statistiche | Superato |
  | 15 | Import privacy, link/QR, presa visione, marketing e revoca | Superato con fixture |
  | 16 | Manifest, worker, aggiornamenti e icone PWA | Test automatici superati; nessun telefono fisico |
  | 17 | Usabilità mobile Admin | Controllati breakpoint e target minimi nei test/codice; UI Admin autenticata non verificata visivamente |
  | 18 | Ruoli: costi e compensi non visibili agli operatori | Superato via API |
  | 19 | Export CSV, XLSX e PDF | Superato |
  | 20 | Idempotenza e assenza di duplicati | Superato su spese, acquisti, vendite e ricorrenze |

- Suite logica: 138/138 test superati nell'ultima esecuzione completa; controllo
  TypeScript e build superati. PostgreSQL sviluppo: migrazioni `0021`–`0024`
  applicate, `db:check` = 65 tabelle / 821 colonne.
- Limiti: nessuna sessione Admin browserizzata, quindi non si dichiara verificata
  la resa visiva autenticata desktop/mobile. Il flusso allegati non ha avuto un
  upload di prova; il codice mantiene file privati e l'endpoint pubblico
  `/files/supplier-documents/...` restituisce 404. L'installazione PWA su telefono
  fisico non è stata provata. `tests/db/run.sh` richiede un `TEST_DATABASE_URL`
  dedicato e vuoto, non configurato: non è stato eseguito.
- Nessun database di produzione, servizio esterno, DNS, pagamento reale, invio
  email/push o pubblicazione modificati.

## Agenda, lavorazioni e pensione — 30/11/2026

- L'agenda consente di aprire da uno slot il flusso giusto: appuntamento,
  Self-Service, pensione oppure nota/blocco; la vendita al banco resta separata
  e non riserva orari.
- Le richieste con più servizi sono pianificate in fasi consecutive: possono
  usare operatori diversi, selezionati in base a competenze e disponibilità
  reali. L'assegnazione automatica viene ricalcolata sotto lock prima del
  salvataggio; nessuna richiesta diventa confermata automaticamente.
- Le modifiche alle fasi e agli orari in agenda/admin ricontrollano operatori,
  turni, pause, assenze, servizi e risorse. Gli slot contesi sono protetti da
  lock ordinati per ridurre conflitti fra richieste concorrenti.
- La pensione è visibile come intervallo nella timeline; richieste e proposte
  restano arancioni. Dall'agenda si può creare un soggiorno per cliente
  registrato e suo cane, con date/orari, esigenze e alimentazione. La tariffa
  resta vuota se non inserita; capienza e duplicati sovrapposti sono verificati.
  La chiusura guidata registra extra e pagamenti in una transazione, con
  bonifici ancora in attesa di verifica.
- Migrazioni 0018–0020 applicate solo in sviluppo; schema verificato con
  `db:check` (61 tabelle, 757 colonne). La migrazione finale mantiene note
  d'agenda se un operatore o una risorsa viene rimossa. Nessuna migrazione di
  produzione, cancellazione di dati o pubblicazione.
- TypeScript e build superati; suite: 134/134 test superati, inclusi assegnazione
  automatica multi-operatore, pianificazione delle fasi, saldo pensione e
  controlli statici delle migrazioni.
- Collaudo API autenticato in sviluppo con fixture sintetiche: assegnazione fra
  operatori, fasi, competenze, conflitti operatore/risorsa/blocco, capienza,
  chiusura pensione e idempotenza. Fixture eliminate e impronta dei dati
  preesistenti invariata.
- Nessuna schermata admin autenticata verificata visivamente nel browser:
  serve una sessione admin autorizzata per il controllo desktop/mobile. Nessun
  pagamento reale o invio email reale eseguito.

## Allineamento contabilità e pagamenti — 30/11/2026

- Verificati conteggi uguali fra Dashboard, Pagamenti e Statistiche per gli
  stessi intervalli, sia giorno sia mese: esclusi movimenti in attesa, inclusi
  self-service e rimborsi negativi; acconti non sommati due volte.
- Vendita mista di prodotti/prestazioni con quantità e sconti: ordine e incasso
  unici anche con invii concorrenti, ripartizione esatta fra categorie, scarico
  una volta sola e rollback con stock insufficiente.
- Bonifico di vendita in attesa senza scarico né incasso; conferma manuale
  autorizzata, protezione dal secondo clic; blocco dello stato ordine per
  impedire di aggirare la verifica.
- Bonifico appuntamento limitato al proprietario, residuo calcolato dal server,
  deduplicazione e rifiuto senza alterare l'incassato.
- Saldo ordine in due movimenti manuali: scarico solo a copertura completa,
  annullamento del bonifico sostituito, rimborso limitato al ricevuto e
  annullamento tracciato con residuo ricalcolato.
- Bonifico parziale confermato da 20 € su vendita mista da 60 €: ordine ancora
  in attesa, residuo 40 €, stock e punti invariati. Conferma dei successivi
  40 €: ordine completato, uno scarico e un solo accumulo Fidelity. Ripetizione
  rifiutata; successivo riequilibrio dopo rimborso non retrocede uno stato
  spedito né ripete lo scarico/accumulo. Verificato tramite API e database.
- Ranking prodotti filtrato sulla categoria economica salvata nella riga,
  non sulla categoria merceologica del catalogo; prestazioni escluse.
- Upload reale di PDF sintetico nello storage, download per proprietario/admin,
  rifiuto di accesso ad altro cliente/anonimo, URL pubblico inesistente,
  risposta allegato con `private, no-store`. File sintetico eliminato.
- Verificati ricerca con dettagli cliente/animale/prestazioni e cambio giornata
  al confine UTC/Europe/Rome. PayPal/Satispay online restano non attivabili.
- Test d'integrazione in `tests/accounting.integration.ts`, fixture sintetiche
  eliminate e impronta dei record preesistenti invariata.
- Suite: 124 test superati. TypeScript, build e controllo schema superati
  (59 tabelle, 728 colonne). Migrazioni soltanto in sviluppo; nessun dump locale,
  modifica di produzione o pubblicazione. Nessun pagamento o messaggio reale.
- Browser autenticato desktop e mobile 390×844: vendita mista da 65 €, bonifico
  in attesa senza scarico, upload/download del PDF privato dall'area cliente,
  conferma admin con nota, ordine completato e scarico -2 una sola volta.
  Riconciliato il delta di 65 € nelle tre viste; fixture e contabile eliminate.
  Tabella con scorrimento interno e modale utilizzabile su mobile.
- Dopo il passaggio browser, separati i campi/totali delle righe della modale
  desktop e sostituita la label di upload con un pulsante esplicito, per evitare
  che il file input nascosto sia il bersaglio del clic. Queste due rifiniture
  sono state controllate nel codice e in compilazione, non con un secondo
  passaggio browser. Il selettore nativo di file su telefono fisico non è testato.
- Il bonifico richiede coordinate effettive da configurare dal titolare.
  Nessuna installazione PWA su telefono fisico o verifica bancaria reale eseguita.

## Aggiornamento delle PWA aperte e installate — 24/11/2026

- Ogni build genera una versione distinta del service worker, anche se cambia
  soltanto il codice dell'interfaccia.
- Il client verifica aggiornamenti all'avvio, quando torna visibile, al ritorno
  della connessione e ogni cinque minuti mentre è visibile e online.
- Quando cambia il worker di controllo, un avviso propone di ricaricare oppure
  rimandare. Nessun ricaricamento automatico dei moduli compilati.
- Cinque nuovi test verificano rilevamento, prima installazione senza falso
  avviso, controlli periodici, gestione offline e rimozione dei listener.
  Suite complessiva: 50 test superati; TypeScript e build superati.
- Verificata la versione generata nel worker di produzione compilato.
- Nessuna installazione fisica o passaggio fra due release su dispositivo reale
  eseguito. Le vecchie finestre prive del nuovo codice di rilevamento possono
  richiedere una prima riapertura/ricarica dopo la pubblicazione.
- Nessuna pubblicazione eseguita: le installazioni esistenti ricevono la release
  solo dopo il passaggio in produzione autorizzato.

## Ripristino schema di sviluppo — 24/11/2026

- Confrontate 57 tabelle e 685 colonne richieste dallo schema ORM: mancavano
  `dogs.species`, `guest_dogs.species` e `guest_bookings.estimated_price_cents`,
  pur risultando già registrata la migrazione che le introduceva.
- Applicata solo in sviluppo la migrazione additiva
  `0009_restore_missing_booking_columns.sql`. Nessuna riesecuzione delle
  migrazioni precedenti e nessuna modifica ai prezzi del catalogo.
- Confronto prima/dopo di conteggi e impronte dei dati preesistenti nelle tabelle
  utenti, animali, clienti ospiti, animali ospiti, richieste ospiti e appuntamenti:
  invariati, escludendo dal confronto i nuovi campi.
- `pnpm --filter @workspace/dogs-planet run db:check`: tutte le colonne presenti.
  Il comando controlla lo schema effettivo in sola lettura, non solo il registro.
- Query ORM sulle 57 tabelle e join di richieste ospiti/schede animali eseguiti
  senza errori. Le tre query mirate sono state provate con risultati vuoti:
  il controllo verifica compatibilità SQL, non prestazioni con dati reali.
- Controllo TypeScript, build e suite di 45 test superati.
- Nessun test browser autenticato eseguito; nessuna pubblicazione o modifica
  al database di produzione. La correzione live richiede il successivo passaggio
  di pubblicazione autorizzato, con revisione del diff dello schema.

## Restyling mirato homepage — 22/11/2026

- TypeScript e compilazione: superati. Suite di logica originale: 14/14 superati.
- Verifica browser a **390, 768, 1024, 1280 e 1440 px**: nessuno scorrimento orizzontale, cinque card e una sola foto nell'hero. Controllate visivamente homepage desktop/mobile e card.
- Header: voci desktop senza tagli o sovrapposizioni; hamburger su tablet/mobile, apertura e chiusura con Escape, chiusura dopo navigazione.
- Rotte aperte nel browser: `/toelettatura`, `/servizi`, `/self-service`, `/pensione-casalinga`, `/fidelity-card`, `/pet-shop`, `/chi-siamo`, `/contatti`, `/richiedi-prenotazione`, `/login`, `/registrazione`, `/account`, `/admin`. Documenti caricati senza errori JavaScript; gli ultimi due mantengono il controllo di accesso, non è un collaudo dei flussi autenticati.
- Pagina shop: titolo LaPappadiPoppy, sottotitolo Coming Soon, nessun carrello o pulsante d'ordine. API pubblica prodotti con `enabled: false` e lista vuota.
- API admin anonima: HTTP 401. Richiesta ordine senza origine: HTTP 403 dal controllo CSRF originale.
- Nessuna migrazione o modifica di dati; nessun intervento a prenotazioni, CRM, autenticazione o pagamenti. Nessuna immagine AI generata: foto e logo originali preservati, illustrazioni ripulite geometricamente in derivati separati.

## Importazione nell'applicazione Replit — 22/11/2026

Ambiente reale Replit, Node.js 24, PostgreSQL dedicato al progetto. Le limitazioni descritte nel resoconto storico qui sotto non valgono per questa verifica.

| Verifica eseguita | Esito |
|---|---|
| `pnpm --filter @workspace/dogs-planet run check` | Superato, nessun errore TypeScript |
| `pnpm --filter @workspace/dogs-planet run build` | Superato |
| `pnpm --filter @workspace/dogs-planet test` | 14/14 superati |
| Entrambe le migrazioni SQL originali su DB vuoto + `tests/db/checks.sql` | Superati in un'unica transazione, interamente annullata prima dell'inizializzazione reale |
| Applicazione effettiva migrazioni | `0001_init.sql` e `0002_documento_completo.sql` registrate |
| Avvio workflow registrato | Server avviato e anteprima visibile |
| Browser homepage | Sito originale, logo e immagini caricati; nessun errore console rilevato |
| `/login`, `/account`, `/admin` | Documento client servito correttamente; non equivale a verifica delle schermate autenticate |
| API health, impostazioni e servizi pubblici | HTTP 200; health `ok: true` |
| API statistiche admin senza sessione | HTTP 401 |
| Manifest PWA e service worker | HTTP 200 |
| Dati iniziali | Un Admin con cambio password obbligatorio, 11 servizi, 3 operatori; zero cani e appuntamenti |

Non sono stati eseguiti tutti i flussi autenticati della checklist, acquisti reali, invio SMTP/push o installazione PWA su dispositivi fisici. Nessun servizio esterno è stato collegato e non è stata eseguita alcuna pubblicazione in produzione.

---

## Resoconto storico fornito dal repository

Data esecuzione: 22/11/2026 · ambiente di sviluppo PromoApp (Linux, Node.js 22, PostgreSQL 16).

> Limite dell'ambiente: in questo ambiente non è possibile scaricare i pacchetti npm, quindi **l'applicazione non è stata avviata** (server e interfaccia non sono stati provati nel browser). I test end-to-end vanno eseguiti su Replit dopo `npm install` con la checklist in fondo. Nessun test è dichiarato superato se non è stato eseguito.

## Test automatici eseguiti

| Suite | Comando | Esito |
|---|---|---|
| Logica di calcolo (14 test) | `npm test` | **14/14 superati** |
| Migrazioni su database vuoto + vincoli di integrità (9 controlli) | `npm run test:db` | **superati** |
| Controllo sintassi di tutti i file TS/TSX | esbuild | **superato** |
| Risoluzione di import/export (server e client) | esbuild bundle | **superato** |

### Dettaglio test logica (`tests/logic.test.ts`)
Disponibilità con turni e senza sovrapposizioni · pause e assenze parziali · ore lavorate al quarto d'ora e compensi (60' = 10 €, 30' = 5 €, 15' = 2,50 €, 7 h 45' = 77,50 €) · settimana di liquidazione che termina il sabato · accumulo punti · scadenza punti (annuale, fissa 31/12, dopo un periodo) · utilizzo punti FIFO · storno punti dopo rimborso · termine per cancellare · consegna per CAP e soglia di gratuità · normalizzazione telefono e frequenza clienti · CSV con `;` e virgolette · template email · fuso orario Europe/Rome con ora legale/solare.

### Dettaglio test database (`tests/db/checks.sql`)
Username unico senza distinzione maiuscole · ruoli ammessi · orari appuntamento coerenti · stesso pagamento del provider non registrabile due volte · accredito punti unico per appuntamento · liquidazione unica per operatore e settimana · contatti importati non autorizzati al marketing per impostazione predefinita · ogni consenso collegato a un soggetto · deduplica email dei contatti.

## Mappa dei 35 test richiesti (punto 36)

| # | Test | Stato |
|---|---|---|
| 6, 7 | Disponibilità orarie, nessuna sovrapposizione | Automatico ✔ (logica) + vincolo/lock DB |
| 12 | Pagamento non duplicato | Automatico ✔ (DB) |
| 14, 15, 16, 17 | Punti: accumulo, utilizzo, scadenza, correzione dopo rimborso | Automatico ✔ (logica + DB) |
| 22, 23, 24 | Ore lavorate, quarti d'ora, liquidazione del sabato | Automatico ✔ (logica + DB) |
| 26 | Registrazione consensi | Automatico ✔ (DB) |
| 1–5, 8–11, 13, 18–21, 25, 27–35 | Flussi completi su app avviata | **Da eseguire su Replit** con la checklist seguente |

## Checklist da eseguire su Replit (dopo il primo avvio)

1. Registrazione cliente e login · 2. Verifica email · 3. Due cani per lo stesso cliente
4. Richiesta appuntamento → messaggio "Richiesta inviata. Attendi la conferma di Dog's Planet."
5. Martina non deve comparire per "Tosatura"; Enmanuel non per "Stripping naturale"; Ilaria solo il sabato 09–13
6. Due richieste sullo stesso orario/operatore: la seconda deve essere rifiutata
7. Gestionale: conferma, proposta di nuovo orario (accettata dal cliente), rifiuto
8. Richiesta pagamento dopo la conferma (con Stripe in modalità test) e registrazione incasso in negozio
9. Completamento → storico trattamento del cane e punti accreditati; rimborso → punti stornati
10. Prodotto con variante, shop attivato, acquisto, scarico magazzino; shop disattivato → "Pet Shop – In arrivo"
11. Incasso self-service visibile nelle statistiche separato dalla toelettatura
12. Ore di un operatore (es. 08:45–16:30) → 7 h 45' = 77,50 €; liquidazione del sabato segnata come pagata; export PDF/Excel
13. Utente "Responsabile" con soli permessi agenda: le altre voci di menu non compaiono e le API rispondono 403
14. Email (con SMTP) e push (con VAPID) su Android e su iPhone con app aggiunta alla Home
15. Richiesta pensione → proposta nuove date → accettazione
16. Modifica servizi, turni e testi del sito dal gestionale; logo e mascotte visibili in header, home, footer, login, gestionale, email, PDF
