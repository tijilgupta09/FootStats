// ═══════════════════════════════════════════════════════════════
// FootStats — k6 Load Test (REST API + Socket.io WebSocket)
// Run:
//   k6 run scripts/load-test.js
//   k6 run -e BASE_URL=https://api.example.com scripts/load-test.js
// ═══════════════════════════════════════════════════════════════

import http from 'k6/http';
import ws from 'k6/ws';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const BASE_URL = (__ENV.BASE_URL || 'http://localhost:4000').replace(/\/+$/, '');
const WS_URL =
  __ENV.WS_URL ||
  `${BASE_URL.replace(/^http/, 'ws')}/socket.io/?EIO=4&transport=websocket`;
const WS_SESSION_MS = Number(__ENV.WS_SESSION_MS || 15000);

// ─── Custom Metrics ──────────────────────────────────────────
const liveMatchesLatency = new Trend('live_matches_duration', true);
const competitionsLatency = new Trend('competitions_duration', true);
const wsConnectLatency = new Trend('ws_connect_duration', true);
const wsEventsReceived = new Counter('ws_events_received');
const httpErrorRate = new Rate('http_error_rate');
const wsErrorRate = new Rate('ws_error_rate');

// ─── Load Scenarios & Thresholds ─────────────────────────────
export const options = {
  scenarios: {
    rest_traffic: {
      executor: 'ramping-vus',
      exec: 'restScenario',
      startVUs: 0,
      stages: [
        { duration: '20s', target: 25 },
        { duration: '40s', target: 75 },
        { duration: '60s', target: 75 },
        { duration: '20s', target: 0 },
      ],
      gracefulRampDown: '10s',
    },
    ws_dashboard: {
      executor: 'ramping-vus',
      exec: 'wsDashboardScenario',
      startVUs: 0,
      stages: [
        { duration: '20s', target: 20 },
        { duration: '40s', target: 50 },
        { duration: '60s', target: 50 },
        { duration: '20s', target: 0 },
      ],
      gracefulRampDown: '10s',
    },
  },
  thresholds: {
    http_req_duration: ['p(95)<250'],
    'http_req_duration{endpoint:live_matches}': ['p(95)<250'],
    'http_req_duration{endpoint:competitions}': ['p(95)<250'],
    live_matches_duration: ['p(95)<250'],
    competitions_duration: ['p(95)<250'],
    ws_connect_duration: ['p(95)<250'],
    http_req_failed: ['rate<0.01'],
    http_error_rate: ['rate<0.01'],
    ws_error_rate: ['rate<0.05'],
  },
};

function isJsonResponse(res) {
  try {
    const parsed = res.json();
    return parsed !== null && parsed !== undefined;
  } catch {
    return false;
  }
}

// ─── Scenario 1: REST API Traffic ────────────────────────────
export function restScenario() {
  const headers = { Accept: 'application/json' };

  const liveRes = http.get(`${BASE_URL}/api/v1/matches/live`, {
    headers,
    tags: { endpoint: 'live_matches' },
  });
  liveMatchesLatency.add(liveRes.timings.duration);
  const liveOk = check(liveRes, {
    'GET /api/v1/matches/live status 200': (r) => r.status === 200,
    'GET /api/v1/matches/live returns JSON': (r) => isJsonResponse(r),
  });
  httpErrorRate.add(!liveOk);

  sleep(0.3 + Math.random() * 0.7);

  const compRes = http.get(`${BASE_URL}/api/v1/competitions`, {
    headers,
    tags: { endpoint: 'competitions' },
  });
  competitionsLatency.add(compRes.timings.duration);
  const compOk = check(compRes, {
    'GET /api/v1/competitions status 200': (r) => r.status === 200,
    'GET /api/v1/competitions returns JSON': (r) => isJsonResponse(r),
  });
  httpErrorRate.add(!compOk);

  sleep(0.5 + Math.random() * 1.0);
}

// ─── Scenario 2: Socket.io v4 / WebSocket (room:dashboard) ───
export function wsDashboardScenario() {
  const startedAt = Date.now();
  let sioConnected = false;

  const res = ws.connect(WS_URL, { tags: { endpoint: 'ws_dashboard' } }, (socket) => {
    socket.on('message', (msg) => {
      // Engine.IO v4 OPEN packet -> connect to default Socket.IO namespace
      if (msg.startsWith('0')) {
        socket.send('40');
        return;
      }

      // Engine.IO v4 PING -> reply PONG to keep connection alive
      if (msg === '2') {
        socket.send('3');
        return;
      }

      // Socket.IO v4 CONNECT ack -> record handshake time & join room:dashboard
      if (msg.startsWith('40') && !sioConnected) {
        sioConnected = true;
        wsConnectLatency.add(Date.now() - startedAt);
        socket.send('42["subscribe:dashboard"]');
        socket.send('42["join","room:dashboard"]');
        return;
      }

      // Socket.IO v4 EVENT packet
      if (msg.startsWith('42')) {
        wsEventsReceived.add(1);
      }
    });

    socket.on('error', () => {
      wsErrorRate.add(1);
    });

    socket.setTimeout(() => {
      socket.close();
    }, WS_SESSION_MS);
  });

  const wsOk = check(res, {
    'WS upgrade status 101': (r) => r && r.status === 101,
    'Socket.IO connected to room:dashboard': () => sioConnected,
  });
  wsErrorRate.add(!wsOk);

  sleep(1);
}
