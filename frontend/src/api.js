/** Client HTTP minimale per le API Express dell'auditor (proxy locale /api). */

async function request(path, { token, method = 'GET', body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Errore HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export const api = {
  me: (token) => request('/api/me', { token }),
  overview: (token) => request('/api/overview', { token }),
  events: (token, { gatewayId = '', type = '', limit = 100 } = {}) => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (gatewayId) params.set('gateway_id', gatewayId);
    if (type) params.set('type', type);
    return request(`/api/events?${params}`, { token });
  },
  batches: (token, { onlyWithEvents = true, limit = 100 } = {}) => {
    const params = new URLSearchParams({
      limit: String(limit),
      only_with_events: onlyWithEvents ? 'true' : 'false',
    });
    return request(`/api/batches?${params}`, { token });
  },
  alerts: (token, { status = 'all' } = {}) => {
    const params = new URLSearchParams({ status });
    return request(`/api/alerts?${params}`, { token });
  },
  closeAlert: (token, alertId, motivazione) =>
    request(`/api/alerts/${encodeURIComponent(alertId)}/close`, { token, method: 'POST', body: { motivazione } }),
  investigateAlert: (token, alertId, motivazione) =>
    request(`/api/alerts/${encodeURIComponent(alertId)}/investigate`, {
      token,
      method: 'POST',
      body: { motivazione },
    }),
  holds: (token, { status = 'all' } = {}) =>
    request(`/api/holds?${new URLSearchParams({ status })}`, { token }),
  createHold: (token, body) => request('/api/holds', { token, method: 'POST', body }),
  releaseHold: (token, holdId, motivazione) =>
    request(`/api/holds/${encodeURIComponent(holdId)}/release`, { token, method: 'POST', body: { motivazione } }),
  subjectAccess: (token, subject, motivazione) =>
    request('/api/subject-access', { token, method: 'POST', body: { subject, motivazione } }),
  consultations: (token, { limit = 100 } = {}) =>
    request(`/api/consultations?${new URLSearchParams({ limit: String(limit) })}`, { token }),
  proveEvent: (token, gatewayId, seq, tamper = true) =>
    request(`/api/events/${encodeURIComponent(gatewayId)}/${encodeURIComponent(seq)}/prove`, {
      token,
      method: 'POST',
      body: { tamper },
    }),
};
