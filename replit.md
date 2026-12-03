# Dog's Planet – note per Replit

Guida alle operazioni quotidiane del salone: `docs/guida-rapida-fulvio.md`.
Esiti e limiti delle verifiche aggiornati in `docs/TEST.md`.

Progetto PromoApp: sito pubblico + PWA + area clienti + gestionale completo per Dog's Planet (Cernusco sul Naviglio).

- Avvio sviluppo: pulsante **Run** (esegue `npm install && npm run dev`, porta 5000).
- Database: PostgreSQL dedicato di Replit tramite `DATABASE_URL`. Le migrazioni in `migrations/*.sql` si applicano da sole all'avvio in sviluppo. In produzione lo schema è gestito dalla pubblicazione Replit, senza DDL all'avvio.
- Pubblicazione: Deploy → Autoscale (build `npm run build`, run `npm start`).
- Tutta la documentazione è nel `README.md`.

## Applicazione Replit importata

- Il codice originale è in `artifacts/dogs-planet/` del progetto Replit, con struttura interna conservata.
- Workflow registrato: `artifacts/dogs-planet: web`; comando `pnpm --filter @workspace/dogs-planet run dev`, porta tramite `PORT`.
- Non ricostruire né ridisegnare l'app durante l'importazione. Poppins è il font richiesto.
- Usare solo database, Secrets e servizi dedicati a Dog's Planet; nessun dato o Admin trasferito dalla precedente chat.
- `ADMIN_INITIAL_PASSWORD` va fornita in modo sicuro, mai da esempi della documentazione. Il primo accesso con username `Admin` richiede il cambio password.
- Non collegare servizi facoltativi né pubblicare senza autorizzazione.
- Repository sorgente: `https://github.com/promoapp360-prog/fulvio.git`, branch `main`. Non usare force push.

## Identità visiva e shop

- La mascotte si chiama **Poppy** in tutta l'app. Non cambiarne muso, pelliccia o identità e non inventare altri cani o loghi.
- Conservare il logo ufficiale blu/turchese e la foto originale. I derivati puliti delle cinque illustrazioni rimuovono solo frammenti esterni della brand board; gli originali non vanno sovrascritti.
- Nome pubblico dello shop: **LaPappadiPoppy**, seguito da **Coming Soon** finché gli acquisti sono disabilitati. Conservare il backend e-commerce e la rotta `/pet-shop`; non abilitare gli acquisti senza richiesta.
- CTA esatta: **Richiedi la prenotazione online**, con **online** turchese e leggibile sullo sfondo.
- Non riscrivere gestionale o autenticazione. Le successive fasi funzionali approvate dall'utente autorizzano solo gli adeguamenti del percorso richiesto, preservando gli altri dati e le altre funzionalità.
- Prima di consegnare modifiche grafiche, scorrere tutta la homepage su smartphone, tablet e desktop: controllare viso di Poppy, bordi residui, proporzioni, overflow, spazi vuoti, menu e barra dei contatti. Non basta verificare il primo schermo.
- Integrare logo e illustrazioni senza fondi o cornici bianche incorporati. Per Poppy modificare solo lo sfondo/alfa e non ricostruire parti mancanti del cane.
- Installazione PWA: su iPhone mostrare istruzioni reali, non falsi pulsanti; rispettare rinvio e installazione già confermata. Richiedere permessi push solo dopo consenso e click espliciti, mai al caricamento.
- Non dichiarare operativi gli invii senza configurazione dedicata verificata. Web Push usa chiavi VAPID del progetto, non account di altri clienti; l'email rimane il canale principale previsto.

## Contabilità interna

- “Incassato” indica soltanto movimenti pagati, al netto dei rimborsi e incluso il registro self-service; acconti già compresi, bonifici in attesa esclusi. Non confondere una conferma di appuntamento o una contabile con denaro ricevuto.
- Le coordinate Bonifico sono configurate dal titolare nell'admin. Le contabili sono private: mai servite da `/files/` né considerate conferma automatica.
- Riutilizzare i conteggi condivisi; nessun registratore fiscale, fatturazione o gestione buste paga. Guida e collaudo: `docs/accounting.md` e `tests/accounting.integration.ts`.
