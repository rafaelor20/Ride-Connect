import http from 'k6/http';
import { sleep } from 'k6';
import { getBaseUrl, getCredentials, loadOptions } from '../lib/config.js';
import { authHeaders, checkStatus, login } from '../lib/http.js';

export const options = loadOptions('mixed');

const baseUrl = getBaseUrl();

export function setup() {
  return { token: login(baseUrl, getCredentials()) };
}

function rideRead(token) {
  const response = http.get(`${baseUrl}/ride`, {
    ...authHeaders(token),
    tags: { endpoint: 'ride-list' },
  });
  checkStatus(response, 200, 'ride list');
}

function rideEstimate(token) {
  const response = http.post(
    `${baseUrl}/ride/estimate`,
    JSON.stringify({
      origin: 'Av. Paulista, 1000, Sao Paulo',
      destination: 'Parque Ibirapuera, Sao Paulo',
    }),
    {
      ...authHeaders(token),
      tags: { endpoint: 'ride-estimate' },
    },
  );
  checkStatus(response, 200, 'ride estimate');
}

function rideConfirm(token) {
  const response = http.patch(
    `${baseUrl}/ride/confirm`,
    JSON.stringify({
      origin: `Load test origin ${__VU}-${__ITER}`,
      destination: `Load test destination ${__VU}-${__ITER}`,
      distance: 15,
      duration: 900,
      driver: {
        id: 1,
        name: 'Jane Smith',
      },
      value: 18.5,
    }),
    {
      ...authHeaders(token),
      tags: { endpoint: 'ride-confirm' },
    },
  );
  checkStatus(response, 200, 'ride confirm');
}

export default function (data) {
  const choice = Math.random();

  if (choice < 0.1) {
    login(baseUrl, getCredentials());
  } else if (choice < 0.6) {
    rideRead(data.token);
  } else if (choice < 0.9) {
    rideEstimate(data.token);
  } else {
    rideConfirm(data.token);
  }

  sleep(1);
}
