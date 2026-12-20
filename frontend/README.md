# Dashboard Auditor (React + Vite)

Interfaccia web essenziale per la consultazione degli eventi verificati, dei lotti ancorati su Hyperledger Besu (`AuditAnchor`), della prova di inclusione Merkle (con notifica on-chain `AUDIT_SICUREZZA`), degli allarmi `PIN_FAILURE_BURST` e del registro delle consultazioni.

## Avvio in sviluppo

1. Assicurarsi di avere un token: personale, creato con `cd backend && npm run api-user -- --add <id> --name "Nome Cognome" --role AUDITOR` (vedi `backend/README.md`), oppure, se non esistono utenti, il token unico `API_AUDITOR_TOKEN` in `backend/.env`. Il backend deve essere avviato (`cd backend && npm start`, espone le API solo su `127.0.0.1:3001`).
2. Installare e avviare il frontend:

```bash
cd frontend
npm ci --ignore-scripts
npm run dev
```

3. Aprire `http://127.0.0.1:5173` e autenticarsi con il proprio token. In alto compaiono nome e ruolo di chi è collegato; la dashboard mostra solo i comandi ammessi per quel ruolo (il backend rifiuta comunque gli altri).

## Sicurezza

- Le chiamate `/api/*` passano dal proxy locale Vite verso `http://127.0.0.1:3001` e inviano il token nell'header `Authorization: Bearer`.
- Il token è mantenuto solo in `sessionStorage` della scheda corrente (rimosso al logout o alla chiusura della scheda).
- Il `nonce` dei lotti resta esclusivamente in MongoDB e non viene mai restituito dalle API né mostrato nella dashboard.
- Eventi e allarmi mostrano solo lo pseudonimo abbreviato. Lo pseudonimo completo compare solo con **Indaga** su un allarme, dopo aver scritto una motivazione: il backend notifica la consultazione su Besu prima di rispondere, e la finestra dimentica i dati quando viene chiusa.
- **Chiudi allarme** richiede anch'esso una motivazione. Indagini, verifiche e chiusure compaiono nella scheda **Consultazioni**.
- **Conserva per indagine** (su un allarme) e la scheda **Conservazioni** (per un periodo) sospendono la cancellazione a scadenza dei dati coinvolti finché il blocco non viene revocato. Creazione e revoca richiedono una motivazione e finiscono nel registro delle consultazioni.
