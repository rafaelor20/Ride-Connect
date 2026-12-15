import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend, Counter } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:18080';
const USER_EMAIL = __ENV.USER_EMAIL || 'user@test.com';
const USER_PASSWORD = __ENV.USER_PASSWORD || 'qwerasdf';

const healthTrend = new Trend('ep_health_ms', true);
const signInTrend = new Trend('ep_signin_ms', true);
const rideListTrend = new Trend('ep_ride_list_ms', true);
const rideDriverTrend = new Trend('ep_ride_driver_ms', true);
const rideEstimateTrend = new Trend('ep_ride_estimate_ms', true);
const rideConfirmTrend = new Trend('ep_ride_confirm_ms', true);
const errorCounter = new Counter('ep_errors');

const ROUTES = [
  { origin: 'Av. Paulista, 1000, São Paulo', destination: 'Parque Ibirapuera, São Paulo' },
  { origin: 'Aeroporto de Guarulhos, SP', destination: 'Avenida Brigadeiro Faria Lima, São Paulo' },
  { origin: 'Congonhas, São Paulo', destination: 'Pinheiros, São Paulo' },
];

export const options = {
  stages: [
    { duration: '5s', target: 15 },
    { duration: '25s', target: 15 },
    { duration: '5s', target: 0 },
  ],
};

export function setup() {
  const loginRes = http.post(
    `${BASE_URL}/api/auth/sign-in`,
    JSON.stringify({ email: USER_EMAIL, password: USER_PASSWORD }),
    { headers: { 'Content-Type': 'application/json' } },
  );
  if (loginRes.status !== 200) {
    throw new Error(`Setup login failed: ${loginRes.status} ${loginRes.body}`);
  }
  return { token: loginRes.json().token };
}

export default function (data) {
  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${data.token}`,
  };

  const r = Math.random();
  let res;

  if (r < 0.10) {
    res = http.get(`${BASE_URL}/api/health`, { tags: { endpoint: 'health' } });
    healthTrend.add(res.timings.duration);
  } else if (r < 0.20) {
    res = http.post(
      `${BASE_URL}/api/auth/sign-in`,
      JSON.stringify({ email: USER_EMAIL, password: USER_PASSWORD }),
      { headers: { 'Content-Type': 'application/json' }, tags: { endpoint: 'sign_in' } },
    );
    signInTrend.add(res.timings.duration);
  } else if (r < 0.50) {
    res = http.get(`${BASE_URL}/api/ride`, { headers: authHeaders, tags: { endpoint: 'ride_list' } });
    rideListTrend.add(res.timings.duration);
  } else if (r < 0.72) {
    const driverId = (Math.floor(Math.random() * 5) % 5) + 1;
    res = http.get(`${BASE_URL}/api/ride?driver_id=${driverId}`, {
      headers: authHeaders,
      tags: { endpoint: 'ride_list_driver' },
    });
    rideDriverTrend.add(res.timings.duration);
  } else if (r < 0.88) {
    const route = ROUTES[Math.floor(Math.random() * ROUTES.length)];
    res = http.post(`${BASE_URL}/api/ride/estimate`, JSON.stringify(route), {
      headers: authHeaders,
      tags: { endpoint: 'ride_estimate' },
    });
    rideEstimateTrend.add(res.timings.duration);
  } else {
    res = http.patch(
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
    rideConfirmTrend.add(res.timings.duration);
  }

  const ok = check(res, { 'status is 200': (resp) => resp.status === 200 });
  if (!ok) errorCounter.add(1);

  sleep(0.05);
}
