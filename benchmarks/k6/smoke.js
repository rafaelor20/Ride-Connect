import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:18080';
const USER_EMAIL = __ENV.USER_EMAIL || 'user@test.com';
const USER_PASSWORD = __ENV.USER_PASSWORD || 'qwerasdf';

export const options = {
  vus: 2,
  duration: '15s',
  thresholds: {
    http_req_failed: ['rate<0.05'],
    http_req_duration: ['p(95)<3000'],
  },
};

export function setup() {
  const loginRes = http.post(
    `${BASE_URL}/api/auth/sign-in`,
    JSON.stringify({ email: USER_EMAIL, password: USER_PASSWORD }),
    { headers: { 'Content-Type': 'application/json' } },
  );
  check(loginRes, { 'setup login 200': (r) => r.status === 200 });
  const body = loginRes.json();
  return { token: body.token };
}

export default function (data) {
  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${data.token}`,
  };

  const healthRes = http.get(`${BASE_URL}/api/health`, { tags: { endpoint: 'health' } });
  check(healthRes, { 'health 200': (r) => r.status === 200 });

  const ridesRes = http.get(`${BASE_URL}/api/ride`, {
    headers: authHeaders,
    tags: { endpoint: 'ride_list' },
  });
  check(ridesRes, { 'ride list 200': (r) => r.status === 200 });

  const driverRidesRes = http.get(`${BASE_URL}/api/ride?driver_id=1`, {
    headers: authHeaders,
    tags: { endpoint: 'ride_list_driver' },
  });
  check(driverRidesRes, { 'ride list by driver 200': (r) => r.status === 200 });

  const estRes = http.post(
    `${BASE_URL}/api/ride/estimate`,
    JSON.stringify({
      origin: 'Av. Paulista, 1000, São Paulo',
      destination: 'Parque Ibirapuera, São Paulo',
    }),
    { headers: authHeaders, tags: { endpoint: 'ride_estimate' } },
  );
  check(estRes, { 'ride estimate 200': (r) => r.status === 200 });

  const confirmRes = http.patch(
    `${BASE_URL}/api/ride/confirm`,
    JSON.stringify({
      origin: 'Av. Paulista, 1000, São Paulo',
      destination: 'Parque Ibirapuera, São Paulo',
      distance: 10,
      duration: 600,
      driver: { id: 1, name: 'Jane Smith' },
      value: 15,
    }),
    { headers: authHeaders, tags: { endpoint: 'ride_confirm' } },
  );
  check(confirmRes, { 'ride confirm 200': (r) => r.status === 200 });

  sleep(0.5);
}
