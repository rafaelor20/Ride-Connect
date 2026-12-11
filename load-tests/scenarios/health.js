import http from 'k6/http';
import { sleep } from 'k6';
import { getBaseUrl, loadOptions } from '../lib/config.js';
import { checkStatus } from '../lib/http.js';

export const options = loadOptions('health');

const baseUrl = getBaseUrl();

export default function () {
  const response = http.get(`${baseUrl}/health`, {
    tags: { endpoint: 'health' },
  });

  checkStatus(response, 200, 'health');
  sleep(1);
}
