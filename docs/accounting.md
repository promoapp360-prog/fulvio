# Contabilità gestionale e bonifici

## Definizioni condivise

- **Incassato**: movimenti `pagato`, in base alla data effettiva di pagamento
  (data di creazione solo per lo storico privo di data pagamento), più il
  registro self-service. I rimborsi sono sottratti.
- Acconti, saldi e pagamenti parziali sono movimenti distinti. Gli acconti
  indicati “di cui” sono già inclusi nel totale, non vanno sommati di nuovo.
- Una prenotazione confermata, un ordine in attesa o una contabile caricata non
  sono denaro ricevuto.
- Le giornate e i mesi utilizzano **Europe/Rome**, compresa l'ora legale.
- Il **residuo da incassare** è il saldo attuale di appuntamenti, ordini non
  annullati e soggiorni confermati/in corso/completati. Non è l'incassato del
  periodo selezionato.
- Dashboard, Pagamenti e Statistiche utilizzano `server/services/accounting.ts`.
  Agenda, ordini e pensione riusano la regola dei movimenti pagati con rimborso
  negativo. Il self-service rimane nel registro esistente: non viene copiato in
  `payments`.

## Vendite con più righe

Da **Pagamenti → Vendita prodotti e servizi**, oppure da **Ordini**, si possono
selezionare prodotti/varianti e prestazioni attive dello stesso catalogo.
Ogni riga conserva nome, categoria economica, quantità, prezzo e sconto
complessivo di riga. Le categorie si configurano in **Impostazioni → Pagamenti**.

I prezzi proposti provengono dal catalogo ma possono essere corretti sulla
singola vendita, senza alterare il listino. Si registra un unico ordine e un
unico movimento d'incasso. Stock, ordine e incasso vengono aggiornati nella
stessa transazione. La chiave di invio evita registrazioni duplicate anche con
richieste concorrenti; lo scarico del magazzino rimane protetto per ordine.

I ricavi si ripartiscono sulle righe nette. Eventuali sconti complessivi e
pagamenti parziali/rimborsi vengono ripartiti proporzionalmente, assegnando
l'arrotondamento all'ultima quota: la somma resta esatta al centesimo.
Gli ordini storici senza nuove categorie restano leggibili senza riclassificarli
o riscriverli. Nelle viste filtrate per categoria il totale è la quota attribuita,
mentre il movimento nella tabella mantiene il suo importo originale completo.

I codici promozionali shop non vengono applicati alle vendite miste con servizi.
I punti Fidelity possono scontare la parte prodotto, non una prestazione
arbitraria; non si impegnano punti su bonifici ancora da verificare.

## Bonifico

L'Admin imposta intestatario, IBAN valido, causale suggerita e istruzioni in
**Impostazioni → Pagamenti**. Nessun dato bancario reale è precompilato.
Il bonifico pubblico rimane spento finché non viene configurato e abilitato.
I segnaposto della causale sono `{pagamento}`, `{appuntamento}` e `{ordine}`.
L'importo richiesto deriva dal residuo dell'appuntamento o dalla vendita, non
da un valore scelto liberamente dal cliente.

- Il cliente può scegliere bonifico per un appuntamento per cui il salone ha
  richiesto un pagamento. In **Area personale → Pagamenti** trova istruzioni,
  importo e caricamento facoltativo della contabile.
- Una contabile PDF/JPG/PNG/WebP, massimo 5 MB, è persistita nello storage
  esistente e scaricabile soltanto dal proprietario o dal personale autorizzato.
  Non viene pubblicato un URL `/files/`. Le immagini vengono ridimensionate e
  ricodificate; i download sono allegati con `private, no-store`.
- Il cliente può in alternativa inviarla a `info@dogsplanet.it`. Il gestionale
  non legge automaticamente la casella e non considera un'email prova di incasso.
- **Conferma bonifico** richiede verifica umana dell'accredito e una nota.
  Soltanto questa operazione registra il denaro come ricevuto; lo scarico delle
  vendite in attesa avviene una volta sola quando la somma degli incassi copre
  l'intero ordine. Un bonifico parziale riduce il residuo senza completare la
  vendita, scaricare prodotti o attribuire punti per l'intero ordine.
- Il saldo non retrocede ordini già in lavorazione/spediti/completati e non
  ripete gli effetti di completamento già eseguiti.
- È possibile rifiutare il bonifico mantenendone lo storico. Un saldo registrato
  con un altro metodo chiude il bonifico dell'ordine ancora pendente.

Stripe non è stato sostituito. PayPal/Satispay online sono soltanto predisposti
e non attivabili dall'interfaccia finché manca l'integrazione dedicata.
La voce manuale Satispay esistente documenta un incasso già avvenuto, senza
contattare provider o avviare pagamenti.

## Verifiche e limiti

`NODE_ENV=development pnpm --filter @workspace/dogs-planet exec tsx tests/accounting.integration.ts`
usa esclusivamente fixture sintetiche, verifica la riconciliazione e pulisce i
record creati, confrontando l'impronta dei dati preesistenti prima/dopo.
Non eseguirlo in produzione. Non vengono effettuati bonifici, pagamenti Stripe
o invii email/push reali.

`NODE_ENV=development pnpm --filter @workspace/dogs-planet exec tsx tests/stripe-webhook.integration.ts`
simula acconto, saldo e rimborsi ripetuti su record sintetici; verifica Agenda,
Dashboard, Pagamenti e Statistiche e rimuove le fixture. `pnpm test` include
anche la richiesta Checkout con `fetch` simulato e la verifica della firma,
senza contattare Stripe.

## Pagamenti con storico lungo

La lista filtra e ordina i movimenti in SQL e mostra 50 righe per pagina
(massimo 100). Il conteggio e i totali contabili usano tutti i movimenti che
corrispondono ai filtri, non soltanto quelli visibili; il CSV, Excel e PDF
esportano l'intero risultato filtrato e ignorano la pagina corrente.
Il riepilogo contabile seleziona prima i pagamenti del periodo e poi aggrega le
righe ordine soltanto per gli ordini coinvolti, mantenendo la ripartizione
proporzionale per categoria e servizio.

Misurazione sul database di sviluppo con 2.500 pagamenti sintetici distribuiti
su 15 anni; il totale di 2.507 comprende anche 7 fixture dell'integrazione:

| Misura | Prima | Dopo |
| --- | ---: | ---: |
| Righe incluse nel risultato | 2.507 | 50 mostrate su 2.507 |
| Payload JSON della lista | circa 1,41 MB | circa 28,4 KB |
| Tempo richiesta lista | 279–402 ms (due prove) | 163–445 ms (mediana di tre prove per ciascuna esecuzione) |
| RSS server prima → dopo la prova | 554 → 557 MiB | 506 → 620 MiB nell'ultima esecuzione |

La ricerca sintetica ha restituito 50 righe su 2.500 corrispondenze in 232–301 ms;
il CSV ha mantenuto tutte le 2.507 righe. Il payload della pagina è diminuito di
circa il 98%. I tempi e l'RSS sono variati tra esecuzioni: la memoria riportata
è l'RSS del processo prima e dopo la misura, non un confronto tra processi
equivalenti. Non si dichiara quindi una riduzione stabile dei tempi o della
memoria. I totali globali continuano volutamente a elaborare l'intero insieme
filtrato, indipendentemente dalla pagina.

Le migrazioni nuove sono `0016`, `0017` e `0018`, additive per i dati esistenti.
Nessun export locale completo del database viene creato: per lo sviluppo si
utilizzano i checkpoint Replit. Nessuna modifica al database di produzione o
pubblicazione è stata eseguita durante questo intervento.

Questi conteggi non sono registratore fiscale, fatturazione, scontrini,
corrispettivi telematici o buste paga. Si riutilizza lo storage del progetto;
nessun nuovo provider o abbonamento è stato attivato.
