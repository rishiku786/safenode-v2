/* SafeNode Browser Demo Client (uses real local Express + Socket.IO endpoints) */
(() => {
  const state = {
    a1Token: null,
    a2Token: null,
    u1Token: null,
    a1Id: null,
    u1Id: null,
    lastSosEventId: null,
    lastSyncAt: null,
    sockA1: null,
    sockA2: null,
    a2Count: 0,
    alerts: [],
  };

  const $ = (id) => document.getElementById(id);

  function log(msg, data) {
    const line = `[${new Date().toISOString()}] ${msg}${data ? ' ' + JSON.stringify(data) : ''}\n`;
    $('eventLog').textContent = line + $('eventLog').textContent;
  }

  async function api(path, method = 'GET', body = null, token = null) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
    return json;
  }

  function renderAlerts() {
    if (state.alerts.length === 0) {
      $('alertsList').textContent = 'No alerts yet.';
      return;
    }
    $('alertsList').innerHTML = '';
    state.alerts.forEach((a) => {
      const id = a._id || a.alertId;
      const div = document.createElement('div');
      div.className = 'alert-row';
      div.innerHTML = `<strong>${a.type}</strong> — <span>${a.status}</span> (v${a.version || 1})<br/><small>ID: ${id}</small><br/>`;
      if (a.status === 'SENT') {
        const ackBtn = document.createElement('button');
        ackBtn.textContent = 'Acknowledge';
        ackBtn.onclick = async () => {
          const updated = await api(`/api/alerts/${id}/acknowledge`, 'PATCH', {}, state.a1Token);
          mergeAlerts([updated]);
          log('A1 acknowledged alert', { id, status: updated.status });
        };
        div.appendChild(ackBtn);
      }
      if (a.status === 'SENT' || a.status === 'ACKNOWLEDGED') {
        const resBtn = document.createElement('button');
        resBtn.className = 'secondary';
        resBtn.textContent = 'Resolve';
        resBtn.onclick = async () => {
          const updated = await api(`/api/alerts/${id}/resolve`, 'PATCH', { notes: 'Demo resolved' }, state.a1Token);
          mergeAlerts([updated]);
          log('A1 resolved alert', { id, status: updated.status });
        };
        div.appendChild(resBtn);
      }
      $('alertsList').appendChild(div);
    });
  }

  function mergeAlerts(incoming) {
    const map = new Map(state.alerts.map((a) => [a._id || a.alertId, a]));
    for (const item of incoming) {
      const id = item._id || item.alertId;
      const cur = map.get(id);
      if (!cur || (item.version || 0) > (cur.version || 0)) {
        map.set(id, { ...cur, ...item, _id: id });
      }
    }
    state.alerts = Array.from(map.values()).sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    renderAlerts();
  }

  function connectA1() {
    if (state.sockA1) state.sockA1.close();
    state.sockA1 = window.io({ auth: { token: state.a1Token }, transports: ['websocket'] });
    state.sockA1.on('connect', () => {
      $('sockStatus').textContent = 'Socket.IO: A1 Connected';
      log('A1 Socket.IO connected');
    });
    state.sockA1.on('alert:new', (a) => {
      mergeAlerts([a]);
      log('A1 received alert:new', a);
    });
    state.sockA1.on('alert:updated', (a) => {
      mergeAlerts([a]);
      log('A1 received alert:updated', a);
    });
  }

  $('btnSetup').onclick = async () => {
    const suffix = Date.now();
    const a1 = await api('/api/auth/supervisor/register', 'POST', {
      name: 'Admin One', email: `demo-a1-${suffix}@example.test`, phone: '9000000001', password: 'demo-password', site: 'Mine-1',
    });
    const a2 = await api('/api/auth/supervisor/register', 'POST', {
      name: 'Admin Two', email: `demo-a2-${suffix}@example.test`, phone: '9000000002', password: 'demo-password', site: 'Mine-2',
    });
    const u1 = await api('/api/auth/worker/register', 'POST', {
      name: 'Worker One', employeeId: `DEMO-${suffix}`, email: `demo-u1-${suffix}@example.test`, phone: '8000000001', password: 'demo-password', site: 'Mine-1', supervisorId: a1.id,
    });
    state.a1Id = a1.id;
    state.u1Id = u1.id;
    state.a1Token = (await api('/api/auth/supervisor/login', 'POST', { email: `demo-a1-${suffix}@example.test`, password: 'demo-password' })).token;
    state.a2Token = (await api('/api/auth/supervisor/login', 'POST', { email: `demo-a2-${suffix}@example.test`, password: 'demo-password' })).token;
    state.u1Token = (await api('/api/auth/worker/login', 'POST', { email: `demo-u1-${suffix}@example.test`, password: 'demo-password' })).token;
    state.lastSyncAt = new Date().toISOString();

    connectA1();
    state.sockA2 = window.io({ auth: { token: state.a2Token }, transports: ['websocket'] });
    state.sockA2.on('alert:new', () => {
      state.a2Count += 1;
      $('a2Status').textContent = `A2 received ${state.a2Count} events`;
    });

    $('setupStatus').textContent = `Ready: U1 (${u1.id}) linked to A1 (${a1.id}); A2 (${a2.id}) isolated.`;
    log('Synthetic accounts & sockets ready');
  };

  $('btnNormal').onclick = async () => {
    const payload = {
      eventId: `demo-norm-${Date.now()}`,
      accel: { x: 1.2, y: 9.5, z: 1.8 },
      gyro: { x: 0.1, y: 0.1, z: 0.05 },
      gps: { lat: 28.6139, lng: 77.2090, accuracy: 5 },
      timestamp: new Date().toISOString(),
    };
    $('sensorPreview').textContent = JSON.stringify(payload, null, 2);
    const res = await api('/api/sensors/data', 'POST', payload, state.u1Token);
    log('Normal reading sent', res);
  };

  $('btnFall').onclick = async () => {
    const t0 = Date.now();
    await api('/api/sensors/data', 'POST', { accel: { x: 0.5, y: 1.0, z: 1.5 }, gps: { lat: 28.6139, lng: 77.209 }, timestamp: new Date(t0).toISOString() }, state.u1Token);
    await api('/api/sensors/data', 'POST', { accel: { x: 15, y: 20, z: 5 }, gps: { lat: 28.6139, lng: 77.209 }, timestamp: new Date(t0 + 300).toISOString() }, state.u1Token);
    const res = await api('/api/sensors/data', 'POST', { accel: { x: 0.2, y: 0.2, z: 0.3 }, gps: { lat: 28.6139, lng: 77.209 }, timestamp: new Date(t0 + 3500).toISOString() }, state.u1Token);
    $('sensorPreview').textContent = JSON.stringify(res, null, 2);
    log('3-stage simulated fall sequence sent', res);
  };

  $('btnSos').onclick = async () => {
    state.lastSosEventId = `demo-sos-${Date.now()}`;
    const res = await api('/api/alerts/sos', 'POST', { eventId: state.lastSosEventId, gps: { lat: 28.6139, lng: 77.2090 } }, state.u1Token);
    log('SOS triggered', { id: res._id, eventId: state.lastSosEventId });
  };

  $('btnDup').onclick = async () => {
    if (!state.lastSosEventId) return log('Trigger SOS first before duplicate replay');
    const res = await api('/api/alerts/sos', 'POST', { eventId: state.lastSosEventId, gps: { lat: 28.6139, lng: 77.2090 } }, state.u1Token);
    log('Duplicate SOS replay response', { id: res._id, duplicate: res.duplicate });
  };

  $('btnDisconnect').onclick = () => {
    state.lastSyncAt = new Date().toISOString();
    if (state.sockA1) state.sockA1.close();
    $('sockStatus').textContent = 'Socket.IO: A1 Disconnected (Offline)';
    log('A1 disconnected for offline simulation');
  };

  $('btnReconnect').onclick = async () => {
    connectA1();
    const syncRes = await api(`/api/alerts/sync?since=${encodeURIComponent(state.lastSyncAt || '')}`, 'GET', null, state.a1Token);
    mergeAlerts(syncRes.alerts || []);
    log('A1 reconnected & synced missed alerts', { count: (syncRes.alerts || []).length });
  };
})();
