# Usare info@dogsplanet.it da Gmail

La casella resta di proprietà di Dog's Planet su Aruba. Le istruzioni seguenti
non richiedono modifiche DNS e non condividono password con PromoApp.

## Ricevere una copia in Gmail tramite inoltro Aruba

1. Accedi a [Webmail Aruba](https://webmail.aruba.it/) con `info@dogsplanet.it`
   e la password della casella.
2. Apri il menu utente in alto a destra, quindi **Impostazioni**.
3. Espandi **Messaggi e scrittura** e apri **Inoltro automatico**.
4. Scegli **Crea inoltro automatico**, inserisci l'indirizzo Gmail e scegli se
   conservare una copia nella casella Aruba.
5. Salva e conferma l'eventuale messaggio di verifica ricevuto da Aruba.
6. Invia una mail di prova da un terzo indirizzo e controlla anche Spam.

Questa configurazione è gestita dal titolare in Webmail e non comporta accesso
al pannello DNS. L'inoltro può influire sui controlli antispam; per problemi di
recapito, verificare SPF/DKIM/DMARC con Aruba prima di modificare record DNS.

## Leggere e inviare dall'app Gmail

Nell'app Gmail su Android o iOS, aggiungi un altro account scegliendo **Altro**
(su iPhone/iPad: **Altro (IMAP)**). Usa l'indirizzo completo come nome utente.
Per la casella di dominio Aruba:

- Posta in arrivo IMAP: `imaps.aruba.it`, porta `993`, SSL/TLS.
- Posta in uscita SMTP: `smtps.aruba.it`, porta `465`, SSL/TLS.
- Autenticazione SMTP: indirizzo completo e password della casella Aruba.

Su iPhone/iPad Aruba indica che il servizio IMAP del dominio deve essere attivo.
Le schermate possono cambiare leggermente fra versioni dell'app.

## Gmail dal browser del computer

Google ha rimosso da gennaio 2026 il recupero POP di caselle esterne in Gmail
web. Inoltre, la guida Google consultata il 30 novembre 2026 annuncia la fine
della funzione **Invia messaggio come** per indirizzi di terze parti a partire
da gennaio 2027. Per una soluzione stabile, usare Webmail Aruba o aggiungere la
casella direttamente a un client/app con IMAP e SMTP. Se si configura
temporaneamente **Invia messaggio come**, verificare il mittente e il
Reply-To con una mail di prova: Google può mostrare anche l'indirizzo Gmail.

## Riferimenti ufficiali consultati

- [Aruba: inoltro automatico da Webmail](https://guide.aruba.it/hosting-e-domini/email/webmail/gestione-messaggi/risposta-automatica-inoltro-automatico)
- [Aruba: parametri di configurazione](https://guide.aruba.it/hosting-e-domini/email/configurazione-posta/parametri-configurazione-posta)
- [Aruba: casella Aruba su Gmail](https://guide.aruba.it/hosting-e-domini/email/configurazione-posta/configurare-casella-aruba-su-gmail)
- [Google: inviare email da un altro indirizzo](https://support.google.com/mail/answer/22370?hl=en)
- [Google: buone pratiche per inoltro a Gmail](https://support.google.com/mail/answer/175365?hl=it)
