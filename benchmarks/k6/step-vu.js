import http from 'k6/http';
import { check } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:18080';
const USER_EMAIL = __ENV.USER_EMAIL || 'user@test.com';
const USER_PASSWORD = __ENV.USER_PASSWORD || 'qwerasdf';
const VUS = Number(__ENV.VUS || 20);
const DURATION = __ENV.DURATION || '15s';
const TARGET = __ENV.TARGET || 'ride_list'; // 'health' | 'ride_list' | 'ride_driver' | 'ride_estimate' | 'signin'

export const options = {
  vus: VUS,
  duration: DURATION,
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

  let res;
  if (TARGET === 'health') {
    res = http.get(`${BASE_URL}/api/health`);
  } else if (TARGET === 'ride_list') {
    res = http.get(`${BASE_URL}/api/ride`, { headers: authHeaders });
  } else if (TARGET === 'ride_driver') {
    res = http.get(`${BASE_URL}/api/ride?driver_id=1`, { headers: authHeaders });
  } else if (TARGET === 'ride_estimate') {
    res = http.post(
      `${BASE_URL}/api/ride/estimate`,
      JSON.stringify({
        origin: 'Av. Paulista, 1000, São Paulo',
        destination: 'Parque Ibirapuera, São Paulo',
      }),
      { headers: authHeaders },
    );
  } else if (TARGET === 'signin') {
    res = http.post(
      `${BASE_URL}/api/auth/sign-in`,
      JSON.stringify({ email: USER_EMAIL, password: USER_PASSWORD }),
      { headers: { 'Content-Type': 'application/json' } },
    );
  } else {
    res = http.get(`${BASE_URL}/api/health`);
  }

  check(res, { 'status 200': (r) => r.status === 200 });
}
