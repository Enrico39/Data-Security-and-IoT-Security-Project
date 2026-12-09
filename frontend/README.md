# Dashboard Auditor (React + Vite)

Interfaccia web essenziale per la consultazione degli eventi verificati, dei lotti ancorati su Hyperledger Besu (`AuditAnchor`), della prova di inclusione Merkle (con notifica on-chain `AUDIT_SICUREZZA`) e degli allarmi `PIN_FAILURE_BURST`.

## Avvio in sviluppo

1. Assicurarsi che in `backend/.env` sia definito `API_AUDITOR_TOKEN` (almeno 16 caratteri) e che il backend sia avviato (`cd backend && npm start`, espone le API solo su `127.0.0.1:3001`).
2. Installare e avviare il frontend:

```bash
cd frontend
npm install
npm run dev
```

3. Aprire `http://127.0.0.1:5173` e autenticarsi con il valore di `API_AUDITOR_TOKEN`.

## Sicurezza

- Le chiamate `/api/*` passano dal proxy locale Vite verso `http://127.0.0.1:3001` e inviano il token nell'header `Authorization: Bearer`.
- Il token è mantenuto solo in `sessionStorage` della scheda corrente (rimosso al logout o alla chiusura della scheda).
- Il `nonce` dei lotti resta esclusivamente in MongoDB e non viene mai restituito dalle API né mostrato nella dashboard.
