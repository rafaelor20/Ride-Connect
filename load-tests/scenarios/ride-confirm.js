import http from 'k6/http';
import { sleep } from 'k6';
import { getBaseUrl, getCredentials, loadOptions } from '../lib/config.js';
import { authHeaders, checkStatus, login } from '../lib/http.js';

export const options = loadOptions('ride-confirm');

const baseUrl = getBaseUrl();

export function setup() {
  return { token: login(baseUrl, getCredentials()) };
}

export default function (data) {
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
      ...authHeaders(data.token),
      tags: { endpoint: 'ride-confirm' },
    },
  );

  checkStatus(response, 200, 'ride confirm');
  sleep(1);
}
