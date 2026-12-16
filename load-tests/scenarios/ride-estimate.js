import http from 'k6/http';
import { sleep } from 'k6';
import { getBaseUrl, getCredentials, loadOptions } from '../lib/config.js';
import { authHeaders, checkStatus, login } from '../lib/http.js';

export const options = loadOptions('ride-estimate');

const baseUrl = getBaseUrl();

export function setup() {
  return { token: login(baseUrl, getCredentials()) };
}

export default function (data) {
  const response = http.post(
    `${baseUrl}/ride/estimate`,
    JSON.stringify({
      origin: 'Av. Paulista, 1000, Sao Paulo',
      destination: 'Parque Ibirapuera, Sao Paulo',
    }),
    {
      ...authHeaders(data.token),
      tags: { endpoint: 'ride-estimate' },
    },
  );

  checkStatus(response, 200, 'ride estimate');
  sleep(1);
}
