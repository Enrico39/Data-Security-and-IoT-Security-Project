import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { api } from './api.js';

const SESSION_KEY = 'ac_auditor_token';

function fmtTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('it-IT', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function shortHex(val, head = 10, tail = 6) {
  if (!val) return '—';
  if (val.length <= head + tail + 1) return val;
  return `${val.slice(0, head)}…${val.slice(-tail)}`;
}

function formatFactors(factors) {
  if (!factors || typeof factors !== 'object') return '—';
  const sym = (v) => (v === 'ok' ? '✓' : v === 'fail' ? '✗' : '–');
  return `badge ${sym(factors.badge)} · pin ${sym(factors.pin)}`;
}

/** Descrizione in italiano delle azioni del registro delle consultazioni. */
const ACTION_LABELS = {
  investigate_alert: 'Indagine su allarme',
  prove_event: 'Verifica prova',
  close_alert: 'Chiusura allarme',
  create_hold: 'Conservazione per indagine',
  release_hold: 'Revoca conservazione',
  subject_access: "Accesso dell'interessato",
};

/**
 * Testi della finestra della motivazione per ogni azione: titolo,
 * spiegazione e pulsante di conferma.
 */
const REASON_TEXT = {
  investigate: {
    title: 'Indagine su allarme',
    help: "L'indagine mostra lo pseudonimo completo e gli eventi dell'allarme. Viene notificata sul registro Besu e annotata con la motivazione nel registro delle consultazioni.",
    submit: 'Avvia indagine',
  },
  close: {
    title: 'Chiusura allarme',
    help: 'La chiusura viene salvata con la motivazione e annotata nel registro delle consultazioni.',
    submit: 'Chiudi allarme',
  },
  hold: {
    title: 'Conservazione per indagine',
    help: "Sospende la cancellazione a scadenza dei lotti e dell'allarme finché il blocco non viene revocato (art. 17, par. 3, lett. e, GDPR). Usarla solo per un'indagine in corso.",
    submit: 'Sospendi cancellazione',
  },
  release: {
    title: 'Revoca della conservazione',
    help: 'Dopo la revoca, i lotti già scaduti vengono cancellati al giro successivo della cancellazione a scadenza.',
    submit: 'Revoca blocco',
  },
};

/** Lunghezza minima della motivazione, uguale a quella controllata dal backend. */
const NOTE_MIN = 10;

function eventBadgeClass(type) {
  if (type === 'ACCESS_GRANTED') return 'badge badge-ok';
  if (type === 'ACCESS_DENIED') return 'badge badge-danger';
  return 'badge badge-neutral';
}

export default function App() {
  const [token, setToken] = useState(() => sessionStorage.getItem(SESSION_KEY) || '');
  const [tokenInput, setTokenInput] = useState('');
  const [authError, setAuthError] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  // Utente collegato (token personale): nome e ruolo mostrati in alto.
  const [me, setMe] = useState(null);

  const [tab, setTab] = useState('events');
  const [overview, setOverview] = useState(null);
  const [events, setEvents] = useState([]);
  const [batches, setBatches] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const [consultations, setConsultations] = useState([]);
  const [holds, setHolds] = useState([]);
  const [holdForm, setHoldForm] = useState({ from: '', to: '', note: '', error: '', loading: false });
  // Diritto di accesso dell'interessato: modulo riservato al DPO.
  const [accessForm, setAccessForm] = useState({ subject: '', note: '', error: '', loading: false, done: '' });
  const accessSubjectId = useId();
  const accessNoteId = useId();
  const [loadError, setLoadError] = useState('');
  const [lastUpdated, setLastUpdated] = useState(null);
  const [autoRefresh, setAutoRefresh] = useState(true);

  const [gatewayFilter, setGatewayFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [onlyWithEvents, setOnlyWithEvents] = useState(true);

  const [proofState, setProofState] = useState({ loading: false, error: '', data: null, target: null });
  const dialogRef = useRef(null);
  const dialogTitleId = useId();

  // Finestra per indagini e chiusure di allarmi: entrambe richiedono una motivazione.
  const [reasonState, setReasonState] = useState({
    mode: null, targetId: null, note: '', loading: false, error: '', result: null,
  });
  const holdFromId = useId();
  const holdToId = useId();
  const holdNoteId = useId();
  const reasonDialogRef = useRef(null);
  const reasonTitleId = useId();
  const reasonNoteId = useId();
  const consultationsCaptionId = useId();
  const eventsCaptionId = useId();
  const batchesCaptionId = useId();

  const logout = useCallback((msg = '') => {
    sessionStorage.removeItem(SESSION_KEY);
    setToken('');
    setMe(null);
    setOverview(null);
    setEvents([]);
    setBatches([]);
    setAlerts([]);
    setConsultations([]);
    setHolds([]);
    setAuthError(msg);
  }, []);

  const refreshAll = useCallback(async () => {
    if (!token) return;
    try {
      // I permessi del ruolo arrivano dal backend: si chiede solo ciò che è ammesso.
      const who = await api.me(token);
      const allowed = who.permissions ?? [];
      const [ov, ev, ba, al, co, ho] = await Promise.all([
        api.overview(token),
        api.events(token, { gatewayId: gatewayFilter, type: typeFilter, limit: 100 }),
        api.batches(token, { onlyWithEvents, limit: 100 }),
        api.alerts(token, { status: 'all' }),
        allowed.includes('consultations') ? api.consultations(token, { limit: 100 }) : { items: [] },
        api.holds(token, { status: 'all' }),
      ]);
      setMe(who);
      setOverview(ov);
      setEvents(ev.items || []);
      setBatches(ba.items || []);
      setAlerts(al.items || []);
      setConsultations(co.items || []);
      setHolds(ho.items || []);
      setLoadError('');
      setLastUpdated(new Date());
    } catch (err) {
      if (err.status === 401) {
        logout('Sessione non valida o token rifiutato dal backend.');
      } else {
        setLoadError(err.message);
      }
    }
  }, [token, gatewayFilter, typeFilter, onlyWithEvents, logout]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    if (!token || !autoRefresh) return undefined;
    const id = setInterval(refreshAll, 10_000);
    return () => clearInterval(id);
  }, [token, autoRefresh, refreshAll]);

  async function handleLogin(e) {
    e.preventDefault();
    const candidate = tokenInput.trim();
    if (!candidate) return;
    setAuthLoading(true);
    setAuthError('');
    try {
      await api.me(candidate);
      sessionStorage.setItem(SESSION_KEY, candidate);
      setToken(candidate);
      setTokenInput('');
    } catch (err) {
      setAuthError(err.message || 'Accesso negato');
    } finally {
      setAuthLoading(false);
    }
  }

  async function handleProve(gatewayId, seq) {
    setProofState({ loading: true, error: '', data: null, target: `${gatewayId}/${seq}` });
    if (dialogRef.current && !dialogRef.current.open) {
      dialogRef.current.showModal();
    }
    try {
      const data = await api.proveEvent(token, gatewayId, seq, true);
      setProofState({ loading: false, error: '', data, target: `${gatewayId}/${seq}` });
    } catch (err) {
      setProofState({ loading: false, error: err.message, data: null, target: `${gatewayId}/${seq}` });
    }
  }

  /**
   * Apre la finestra della motivazione.
   * @param {'investigate'|'close'|'hold'|'release'} mode - Azione richiesta.
   * @param {string} targetId - Allarme (investigate, close, hold) o blocco (release).
   */
  function openReason(mode, targetId) {
    setReasonState({ mode, targetId, note: '', loading: false, error: '', result: null });
    if (reasonDialogRef.current && !reasonDialogRef.current.open) {
      reasonDialogRef.current.showModal();
    }
  }

  /**
   * Invia la motivazione. L'indagine restituisce lo pseudonimo completo e gli
   * eventi solo dopo che il backend ha registrato la consultazione su Besu.
   */
  async function handleReasonSubmit(e) {
    e.preventDefault();
    const note = reasonState.note.trim();
    if (note.length < NOTE_MIN) {
      setReasonState((st) => ({ ...st, error: `La motivazione deve avere almeno ${NOTE_MIN} caratteri.` }));
      return;
    }
    setReasonState((st) => ({ ...st, loading: true, error: '' }));
    try {
      const { mode, targetId } = reasonState;
      if (mode === 'investigate') {
        const result = await api.investigateAlert(token, targetId, note);
        setReasonState((st) => ({ ...st, loading: false, result }));
      } else {
        if (mode === 'close') await api.closeAlert(token, targetId, note);
        else if (mode === 'hold') await api.createHold(token, { alert_id: targetId, motivazione: note });
        else if (mode === 'release') await api.releaseHold(token, targetId, note);
        reasonDialogRef.current?.close();
      }
      await refreshAll();
    } catch (err) {
      setReasonState((st) => ({ ...st, loading: false, error: err.message }));
    }
  }

  /** Alla chiusura della finestra si dimenticano motivazione e dati dell'indagine. */
  function handleReasonDialogClose() {
    setReasonState({ mode: null, targetId: null, note: '', loading: false, error: '', result: null });
  }

  /**
   * Crea un blocco di conservazione per un periodo, per esempio fra due
   * inventari. Le date del modulo sono nell'ora locale del browser.
   */
  async function handleHoldPeriodSubmit(e) {
    e.preventDefault();
    const note = holdForm.note.trim();
    if (!holdForm.from || !holdForm.to || note.length < NOTE_MIN) {
      setHoldForm((f) => ({ ...f, error: `Indicare inizio, fine e una motivazione di almeno ${NOTE_MIN} caratteri.` }));
      return;
    }
    setHoldForm((f) => ({ ...f, loading: true, error: '' }));
    try {
      await api.createHold(token, {
        from: new Date(holdForm.from).toISOString(),
        to: new Date(holdForm.to).toISOString(),
        motivazione: note,
      });
      setHoldForm({ from: '', to: '', note: '', error: '', loading: false });
      await refreshAll();
    } catch (err) {
      setHoldForm((f) => ({ ...f, loading: false, error: err.message }));
    }
  }

  /**
   * Diritto di accesso (art. 15 GDPR): il DPO estrae gli eventi di un
   * interessato e li scarica come file JSON da consegnargli. Il file si crea
   * nel browser, senza passare da altri servizi.
   */
  async function handleSubjectAccessSubmit(e) {
    e.preventDefault();
    const subject = accessForm.subject.trim().toLowerCase();
    const note = accessForm.note.trim();
    if (!/^[0-9a-f]{64}$/.test(subject) || note.length < NOTE_MIN) {
      setAccessForm((f) => ({
        ...f, done: '', error: `Indicare lo pseudonimo completo (64 caratteri esadecimali) e una motivazione di almeno ${NOTE_MIN} caratteri.`,
      }));
      return;
    }
    setAccessForm((f) => ({ ...f, loading: true, error: '', done: '' }));
    try {
      const report = await api.subjectAccess(token, subject, note);
      const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `accesso-interessato-${subject.slice(0, 8)}.json`;
      link.click();
      URL.revokeObjectURL(url);
      setAccessForm({
        subject: '', note: '', error: '', loading: false,
        done: `Estratti ${report.events.length} eventi: file scaricato. Consegnarlo all'interessato e cancellarlo da questo computer.`,
      });
      await refreshAll();
    } catch (err) {
      setAccessForm((f) => ({ ...f, loading: false, error: err.message }));
    }
  }

  const activeHolds = holds.filter((h) => h.status === 'active').length;
  /**
   * Indica se il ruolo collegato ha un permesso. Serve solo a nascondere i
   * comandi non ammessi: il controllo vero lo fa il backend (risposta 403).
   * @param {string} permission
   * @returns {boolean}
   */
  const can = (permission) => Boolean(me?.permissions?.includes(permission));

  if (!token) {
    return (
      <main className="login-shell">
        <section className="login-card" aria-labelledby="login-title">
          <p className="eyebrow">Controllo Accessi 2FA · Audit &amp; Besu</p>
          <h1 id="login-title">Console Auditor</h1>
          <p className="muted">
            Inserisci il tuo token personale (<code>npm run api-user</code>) per consultare eventi
            verificati, lotti ancorati su Besu e allarmi. Se non esistono utenti, vale il token unico
            <code> API_AUDITOR_TOKEN</code> del backend.
          </p>
          <form onSubmit={handleLogin} className="login-form">
            <label htmlFor="auditor-token">Token personale</label>
            <input
              id="auditor-token"
              type="password"
              autoComplete="current-password"
              placeholder="Token personale (64 caratteri)"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              required
              autoFocus
            />
            {authError && (
              <p className="error-banner" role="alert">
                {authError}
              </p>
            )}
            <button type="submit" className="btn btn-primary" disabled={authLoading}>
              {authLoading ? 'Verifica in corso…' : 'Accedi'}
            </button>
          </form>
        </section>
      </main>
    );
  }

  const stats = overview?.stats;
  const openAlerts = stats?.alerts?.open ?? 0;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <p className="eyebrow">Controllo Accessi 2FA · Laboratorio</p>
          <h1>Console Auditor</h1>
        </div>
        <div className="topbar-actions">
          {me && (
            <span className="status-pill" title={`Identificativo: ${me.id}`}>
              {me.name ? `${me.name} · ${me.role}` : me.role}
            </span>
          )}
          <span className={overview?.anchor?.enabled ? 'status-pill status-ok' : 'status-pill status-warn'}>
            {overview?.anchor?.enabled
              ? `Besu attivo · finestra ${overview.anchor.window_seconds}s`
              : 'Ancoraggio disattivato'}
          </span>
          <label className="toggle-inline">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
            />
            Auto 10s
          </label>
          <button type="button" className="btn btn-ghost" onClick={refreshAll}>
            Aggiorna
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => logout()}>
            Esci
          </button>
        </div>
      </header>

      <main className="main-content">
        {loadError && (
          <div className="error-banner" role="alert">
            {loadError}
          </div>
        )}

        <section className="kpi-grid" aria-label="Riepilogo stato">
          <article className="kpi-card">
            <span className="kpi-label">Eventi verificati</span>
            <strong className="kpi-value">{stats?.events ?? '—'}</strong>
            <span className="kpi-sub">Firme ECDSA P-256 valide</span>
          </article>
          <article className="kpi-card">
            <span className="kpi-label">Gateway registrati</span>
            <strong className="kpi-value">{overview?.gateways?.length ?? '—'}</strong>
            <span className="kpi-sub">
              {overview?.gateways?.map((g) => `${g.gatewayId}: ack ${g.ackedUpTo}`).join(' · ') || 'Nessuno'}
            </span>
          </article>
          <article className="kpi-card">
            <span className="kpi-label">Lotti su Besu</span>
            <strong className="kpi-value">{stats?.batches?.withEvents ?? '—'}</strong>
            <span className="kpi-sub">
              con eventi ({stats?.batches?.total ?? 0} totali, {stats?.batches?.erased ?? 0} cancellati)
            </span>
          </article>
          <article className={`kpi-card ${openAlerts > 0 ? 'kpi-alert' : ''}`}>
            <span className="kpi-label">Allarmi aperti</span>
            <strong className="kpi-value">{openAlerts}</strong>
            <span className="kpi-sub">PIN errati ripetuti ({stats?.alerts?.total ?? 0} totali)</span>
          </article>
        </section>

        <div className="tabs-bar" role="tablist" aria-label="Sezioni console auditor">
          <button
            type="button"
            role="tab"
            id="tab-events"
            aria-selected={tab === 'events'}
            onClick={() => setTab('events')}
          >
            Eventi ({events.length})
          </button>
          <button
            type="button"
            role="tab"
            id="tab-batches"
            aria-selected={tab === 'batches'}
            onClick={() => setTab('batches')}
          >
            Lotti Besu ({batches.length})
          </button>
          <button
            type="button"
            role="tab"
            id="tab-alerts"
            aria-selected={tab === 'alerts'}
            onClick={() => setTab('alerts')}
          >
            Allarmi {openAlerts > 0 ? `(${openAlerts} aperti)` : `(${alerts.length})`}
          </button>
          {can('consultations') && (
            <button
              type="button"
              role="tab"
              id="tab-consultations"
              aria-selected={tab === 'consultations'}
              onClick={() => setTab('consultations')}
            >
              Consultazioni ({consultations.length})
            </button>
          )}
          <button
            type="button"
            role="tab"
            id="tab-holds"
            aria-selected={tab === 'holds'}
            onClick={() => setTab('holds')}
          >
            Conservazioni {activeHolds > 0 ? `(${activeHolds} attive)` : `(${holds.length})`}
          </button>
        </div>

        <section
          role="tabpanel"
          aria-labelledby="tab-events"
          hidden={tab !== 'events'}
          className="panel"
        >
          <div className="toolbar">
            <label>
              Gateway
              <select value={gatewayFilter} onChange={(e) => setGatewayFilter(e.target.value)}>
                <option value="">Tutti</option>
                {overview?.gateways?.map((g) => (
                  <option key={g.gatewayId} value={g.gatewayId}>
                    {g.gatewayId}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Tipo evento
              <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
                <option value="">Tutti</option>
                <option value="ACCESS_GRANTED">ACCESS_GRANTED</option>
                <option value="ACCESS_DENIED">ACCESS_DENIED</option>
                <option value="SIMULATED_UNLOCK_ENDED">SIMULATED_UNLOCK_ENDED</option>
                <option value="GATEWAY_STARTED">GATEWAY_STARTED</option>
              </select>
            </label>
            {lastUpdated && (
              <span className="muted toolbar-meta">Aggiornato: {fmtTime(lastUpdated)}</span>
            )}
          </div>

          <div
            tabIndex={0}
            role="region"
            aria-labelledby={eventsCaptionId}
            className="table-wrapper"
          >
            <table className="events-table">
              <caption id={eventsCaptionId} className="sr-only">
                Eventi di accesso verificati dal backend
              </caption>
              <thead>
                <tr>
                  <th>Gateway / Seq</th>
                  <th>Istante evento</th>
                  <th>Tipo</th>
                  <th>Motivo</th>
                  <th>Fattori</th>
                  <th>Pseudonimo</th>
                  <th>Canale</th>
                  <th>Lotto Besu</th>
                  <th>Verifica</th>
                </tr>
              </thead>
              <tbody>
                {events.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="empty-cell">
                      Nessun evento trovato con i filtri correnti.
                    </td>
                  </tr>
                ) : (
                  events.map((ev) => (
                    <tr key={`${ev.gateway_id}-${ev.seq}`}>
                      <th scope="row" className="mono">
                        {ev.gateway_id} #{ev.seq}
                      </th>
                      <td>{fmtTime(ev.ts)}</td>
                      <td>
                        <span className={eventBadgeClass(ev.type)}>{ev.type}</span>
                      </td>
                      <td>{ev.reason || '—'}</td>
                      <td className="mono">{formatFactors(ev.factors)}</td>
                      <td className="mono">{ev.subject_hint || '—'}</td>
                      <td>
                        <span className={ev.online ? 'badge badge-ok' : 'badge badge-warn'}>
                          {ev.online ? 'Online' : 'Offline'}
                        </span>
                      </td>
                      <td className="mono">
                        {ev.batch_id !== null ? `#${ev.batch_id}` : 'In attesa'}
                      </td>
                      <td>
                        {ev.batch_id !== null && overview?.anchor?.enabled && can('prove') ? (
                          <button
                            type="button"
                            className="btn btn-small"
                            onClick={() => handleProve(ev.gateway_id, ev.seq)}
                          >
                            Verifica prova
                          </button>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section
          role="tabpanel"
          aria-labelledby="tab-batches"
          hidden={tab !== 'batches'}
          className="panel"
        >
          <div className="toolbar">
            <label className="toggle-inline">
              <input
                type="checkbox"
                checked={onlyWithEvents}
                onChange={(e) => setOnlyWithEvents(e.target.checked)}
              />
              Solo lotti con eventi
            </label>
            <span className="muted toolbar-meta">
              Il <code>nonce</code> resta off-chain in MongoDB e non viene mai esposto via API.
            </span>
          </div>

          <div
            tabIndex={0}
            role="region"
            aria-labelledby={batchesCaptionId}
            className="table-wrapper"
          >
            <table className="batches-table">
              <caption id={batchesCaptionId} className="sr-only">
                Lotti ancorati sul contratto AuditAnchor di Hyperledger Besu
              </caption>
              <thead>
                <tr>
                  <th>Lotto</th>
                  <th>Finestra</th>
                  <th>Eventi</th>
                  <th>Stato</th>
                  <th>Blocco</th>
                  <th>Commitment</th>
                  <th>Transazione</th>
                  <th>Ancorato il</th>
                </tr>
              </thead>
              <tbody>
                {batches.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="empty-cell">
                      Nessun lotto da mostrare.
                    </td>
                  </tr>
                ) : (
                  batches.map((b) => (
                    <tr key={b.batch_id}>
                      <th scope="row" className="mono">
                        #{b.batch_id}
                      </th>
                      <td className="mono">{b.window_id}</td>
                      <td>{b.event_count ?? '—'}</td>
                      <td>
                        <span
                          className={
                            b.status === 'anchored'
                              ? 'badge badge-ok'
                              : b.status === 'erased'
                                ? 'badge badge-neutral'
                                : 'badge badge-warn'
                          }
                        >
                          {b.status}
                        </span>
                      </td>
                      <td className="mono">{b.block_number ?? '—'}</td>
                      <td className="mono" title={b.commitment}>
                        {shortHex(b.commitment, 12, 8)}
                      </td>
                      <td className="mono" title={b.tx_hash || ''}>
                        {shortHex(b.tx_hash, 12, 6)}
                      </td>
                      <td>{fmtTime(b.anchored_at)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section
          role="tabpanel"
          aria-labelledby="tab-alerts"
          hidden={tab !== 'alerts'}
          className="panel"
        >
          {alerts.length === 0 ? (
            <p className="empty-state">Nessun allarme registrato.</p>
          ) : (
            <div className="alerts-list">
              {alerts.map((al) => (
                <article key={al.alert_id} className={`alert-card alert-${al.status}`}>
                  <div className="alert-head">
                    <div>
                      <span className={al.status === 'open' ? 'badge badge-danger' : 'badge badge-neutral'}>
                        {al.status === 'open' ? 'APERTO' : 'CHIUSO'}
                      </span>
                      <strong className="alert-title">{al.type}</strong>
                    </div>
                    <div className="alert-actions">
                      {can('investigate') && (
                        <button
                          type="button"
                          className="btn btn-small"
                          onClick={() => openReason('investigate', al.alert_id)}
                        >
                          Indaga
                        </button>
                      )}
                      {can('hold_create') && (
                        <button
                          type="button"
                          className="btn btn-small"
                          onClick={() => openReason('hold', al.alert_id)}
                        >
                          Conserva per indagine
                        </button>
                      )}
                      {al.status === 'open' && can('investigate') && (
                        <button
                          type="button"
                          className="btn btn-small btn-danger"
                          onClick={() => openReason('close', al.alert_id)}
                        >
                          Chiudi allarme
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="alert-meta">
                    <strong>{al.count} tentativi</strong> dal {fmtTime(al.first_ts)} al{' '}
                    {fmtTime(al.last_ts)}
                  </p>
                  <p className="alert-meta">
                    Pseudonimo: <code>{al.subject_hint || '—'}</code>{' '}
                    <span className="muted">(completo solo con un'indagine motivata)</span>
                  </p>
                  <p className="alert-meta">
                    Eventi:{' '}
                    {al.events.map((e) => `${e.gateway_id}#${e.seq}`).join(', ')}
                  </p>
                  {al.close_note && (
                    <p className="alert-meta">
                      Chiuso il {fmtTime(al.closed_at)}: {al.close_note}
                    </p>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>

        <section
          role="tabpanel"
          aria-labelledby="tab-consultations"
          hidden={tab !== 'consultations' || !can('consultations')}
          className="panel"
        >
          {can('subject_access') && (
            <>
              <p className="muted">
                Diritto di accesso dell&apos;interessato (art. 15 GDPR): indicare lo pseudonimo completo
                dell&apos;addetto, ricavato dall&apos;elenco del responsabile della biosicurezza. L&apos;estrazione è
                notificata su Besu con finalità DIRITTO_ACCESSO e annotata qui sotto.
              </p>
              <form className="hold-form" onSubmit={handleSubjectAccessSubmit}>
                <label htmlFor={accessSubjectId} className="hold-note">
                  Pseudonimo dell&apos;interessato
                  <input
                    id={accessSubjectId}
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={64}
                    value={accessForm.subject}
                    onChange={(e) => setAccessForm((f) => ({ ...f, subject: e.target.value }))}
                  />
                </label>
                <label htmlFor={accessNoteId} className="hold-note">
                  Motivazione
                  <input
                    id={accessNoteId}
                    type="text"
                    maxLength={500}
                    value={accessForm.note}
                    onChange={(e) => setAccessForm((f) => ({ ...f, note: e.target.value }))}
                  />
                </label>
                <button type="submit" className="btn btn-primary" disabled={accessForm.loading}>
                  Estrai i dati
                </button>
              </form>
              {accessForm.error && (
                <p className="error-banner" role="alert">
                  {accessForm.error}
                </p>
              )}
              {accessForm.done && (
                <p className="muted" role="status">
                  {accessForm.done}
                </p>
              )}
            </>
          )}
          <div className="table-wrapper" role="region" aria-labelledby={consultationsCaptionId} tabIndex={0}>
            <table className="events-table">
              <caption id={consultationsCaptionId} className="sr-only">
                Registro delle consultazioni: chi ha indagato, verificato o chiuso, con quale motivazione e in
                quale blocco Besu è stata notificata la consultazione
              </caption>
              <thead>
                <tr>
                  <th scope="col">Istante</th>
                  <th scope="col">Azione</th>
                  <th scope="col">Oggetto</th>
                  <th scope="col">Chi</th>
                  <th scope="col">Finalità / ruolo</th>
                  <th scope="col">Motivazione</th>
                  <th scope="col">Lotti</th>
                  <th scope="col">Blocchi notifica</th>
                </tr>
              </thead>
              <tbody>
                {consultations.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="empty-cell">
                      Nessuna consultazione registrata.
                    </td>
                  </tr>
                ) : (
                  consultations.map((c, idx) => (
                    <tr key={`${c.at}-${idx}`}>
                      <td>{fmtTime(c.at)}</td>
                      <td>{ACTION_LABELS[c.action] || c.action}</td>
                      <td className="mono">
                        {c.alert_id
                          ? `allarme ${shortHex(c.alert_id, 8, 4)}`
                          : c.hold_id
                            ? `blocco ${shortHex(c.hold_id, 8, 4)}`
                            : c.subject_hint
                              ? `interessato ${c.subject_hint}`
                              : `${c.gateway_id} #${c.seq}`}
                      </td>
                      <td className="mono">{c.actor_id || '—'}</td>
                      <td className="mono">
                        {c.purpose} / {c.role}
                      </td>
                      <td>{c.note || '—'}</td>
                      <td className="mono">{c.batches.length ? c.batches.map((b) => `#${b}`).join(', ') : '—'}</td>
                      <td className="mono">
                        {c.access_blocks.length ? c.access_blocks.map((b) => `#${b}`).join(', ') : '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
        <section role="tabpanel" aria-labelledby="tab-holds" hidden={tab !== 'holds'} className="panel">
          <p className="muted">
            Un blocco sospende la cancellazione a scadenza dei lotti e degli allarmi di un periodo, finché
            un'indagine su un incidente è in corso. Si crea da un allarme (Conserva per indagine) oppure qui,
            per un periodo, per esempio fra due inventari degli agenti biologici.
          </p>
          {can('hold_create') && (
            <form className="hold-form" onSubmit={handleHoldPeriodSubmit}>
              <label htmlFor={holdFromId}>
                Dal
                <input
                  id={holdFromId}
                  type="datetime-local"
                  value={holdForm.from}
                  onChange={(e) => setHoldForm((f) => ({ ...f, from: e.target.value }))}
                />
              </label>
              <label htmlFor={holdToId}>
                Al
                <input
                  id={holdToId}
                  type="datetime-local"
                  value={holdForm.to}
                  onChange={(e) => setHoldForm((f) => ({ ...f, to: e.target.value }))}
                />
              </label>
              <label htmlFor={holdNoteId} className="hold-note">
                Motivazione
                <input
                  id={holdNoteId}
                  type="text"
                  maxLength={500}
                  value={holdForm.note}
                  onChange={(e) => setHoldForm((f) => ({ ...f, note: e.target.value }))}
                />
              </label>
              <button type="submit" className="btn btn-primary" disabled={holdForm.loading}>
                Sospendi cancellazione
              </button>
            </form>
          )}
          {holdForm.error && (
            <p className="error-banner" role="alert">
              {holdForm.error}
            </p>
          )}

          {holds.length === 0 ? (
            <p className="empty-state">Nessun blocco di conservazione.</p>
          ) : (
            <div className="alerts-list">
              {holds.map((h) => (
                <article key={h.hold_id} className={`alert-card ${h.status === 'active' ? 'alert-open' : ''}`}>
                  <div className="alert-head">
                    <div>
                      <span className={h.status === 'active' ? 'badge badge-warn' : 'badge badge-neutral'}>
                        {h.status === 'active' ? 'ATTIVO' : 'REVOCATO'}
                      </span>
                      <strong className="alert-title">
                        {h.alert_id ? `Allarme ${shortHex(h.alert_id, 8, 4)}` : 'Periodo'}
                      </strong>
                    </div>
                    {h.status === 'active' && can('hold_release') && (
                      <button type="button" className="btn btn-small" onClick={() => openReason('release', h.hold_id)}>
                        Revoca
                      </button>
                    )}
                  </div>
                  <p className="alert-meta">
                    Dati ricevuti dal {fmtTime(h.from)} al {fmtTime(h.to)}
                  </p>
                  <p className="alert-meta">
                    Creato il {fmtTime(h.created_at)}: {h.note}
                  </p>
                  {h.released_at && (
                    <p className="alert-meta">
                      Revocato il {fmtTime(h.released_at)}: {h.release_note}
                    </p>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>
      </main>

      <dialog
        ref={dialogRef}
        aria-labelledby={dialogTitleId}
        closedby="any"
        className="proof-dialog"
      >
        <div className="dialog-header">
          <h1 id={dialogTitleId}>Verifica prova Merkle · {proofState.target}</h1>
          <form method="dialog">
            <button type="submit" className="btn btn-ghost" aria-label="Chiudi finestra">
              Chiudi
            </button>
          </form>
        </div>

        {proofState.loading && <p className="muted">Calcolo prova e confronto con Besu in corso…</p>}

        {proofState.error && (
          <p className="error-banner" role="alert">
            {proofState.error}
          </p>
        )}

        {proofState.data && (
          <div className="proof-body">
            <p className={proofState.data.ok ? 'proof-verdict ok' : 'proof-verdict fail'}>
              {proofState.data.ok ? 'Verifica superata' : 'Verifica fallita'}
            </p>
            <dl className="proof-meta">
              <dt>Lotto / Finestra</dt>
              <dd className="mono">
                #{proofState.data.batch_id} / {proofState.data.window_id}
              </dd>
              <dt>Posizione foglia</dt>
              <dd>
                {proofState.data.leaf_index + 1} di {proofState.data.event_count} (prova di{' '}
                {proofState.data.proof_hashes_count} hash)
              </dd>
              <dt>Commitment</dt>
              <dd className="mono break">{proofState.data.commitment}</dd>
              <dt>Blocco notifica auditor</dt>
              <dd className="mono">#{proofState.data.access_block}</dd>
            </dl>
            <ul className="checks-list">
              {proofState.data.checks.map((c, idx) => (
                <li key={idx} className={c.ok ? 'check-ok' : 'check-fail'}>
                  <span className="check-tag">{c.ok ? 'OK' : 'ERRORE'}</span>
                  <span>{c.label}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </dialog>

      <dialog
        ref={reasonDialogRef}
        aria-labelledby={reasonTitleId}
        closedby="any"
        className="proof-dialog"
        onClose={handleReasonDialogClose}
      >
        <div className="dialog-header">
          <h1 id={reasonTitleId}>
            {REASON_TEXT[reasonState.mode]?.title ?? ''}
          </h1>
          <form method="dialog">
            <button type="submit" className="btn btn-ghost" aria-label="Chiudi finestra">
              Chiudi
            </button>
          </form>
        </div>

        {!reasonState.result && (
          <form className="login-form" onSubmit={handleReasonSubmit}>
            <p className="muted">
              {REASON_TEXT[reasonState.mode]?.help ?? ''}
            </p>
            <label htmlFor={reasonNoteId}>Motivazione</label>
            <textarea
              id={reasonNoteId}
              rows={3}
              maxLength={500}
              required
              value={reasonState.note}
              onChange={(e) => setReasonState((st) => ({ ...st, note: e.target.value }))}
            />
            {reasonState.error && (
              <p className="error-banner" role="alert">
                {reasonState.error}
              </p>
            )}
            <button type="submit" className="btn btn-primary" disabled={reasonState.loading}>
              {reasonState.loading ? 'Invio in corso…' : (REASON_TEXT[reasonState.mode]?.submit ?? 'Conferma')}
            </button>
          </form>
        )}

        {reasonState.result && (
          <div className="proof-body">
            <dl className="proof-meta">
              <dt>Pseudonimo completo</dt>
              <dd className="mono break">{reasonState.result.subject}</dd>
              <dt>Notifica su Besu</dt>
              <dd className="mono">
                {reasonState.result.notified_on_chain
                  ? reasonState.result.access_blocks.map((b) => `blocco #${b}`).join(', ') || 'nessun lotto ancorato'
                  : 'ancoraggio disattivato: solo registro locale'}
              </dd>
              {reasonState.result.unanchored_events > 0 && (
                <>
                  <dt>Eventi non ancora ancorati</dt>
                  <dd>{reasonState.result.unanchored_events}</dd>
                </>
              )}
              {reasonState.result.expired_events > 0 && (
                <>
                  <dt>Eventi già cancellati a scadenza</dt>
                  <dd>{reasonState.result.expired_events}</dd>
                </>
              )}
            </dl>
            <ul className="checks-list">
              {reasonState.result.events.map((e) => (
                <li key={`${e.gateway_id}-${e.seq}`} className="check-fail">
                  <span className="check-tag">{e.reason || e.type}</span>
                  <span className="mono">
                    {e.gateway_id} #{e.seq} · {fmtTime(e.ts)} · {formatFactors(e.factors)} ·{' '}
                    {e.batch_id !== null ? `lotto #${e.batch_id}` : 'non ancorato'}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </dialog>
    </div>
  );
}
