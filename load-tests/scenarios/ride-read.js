import http from 'k6/http';
import { sleep } from 'k6';
import { getBaseUrl, getCredentials, loadOptions } from '../lib/config.js';
import { authHeaders, checkStatus, login } from '../lib/http.js';

export const options = loadOptions('ride-read');

const baseUrl = getBaseUrl();

export function setup() {
  return { token: login(baseUrl, getCredentials()) };
}

export default function (data) {
  const response = http.get(`${baseUrl}/ride`, {
    ...authHeaders(data.token),
    tags: { endpoint: 'ride-list' },
  });

  checkStatus(response, 200, 'ride list');
  sleep(1);
}
