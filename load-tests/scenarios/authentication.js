import { sleep } from 'k6';
import { getBaseUrl, getCredentials, loadOptions } from '../lib/config.js';
import { login } from '../lib/http.js';

export const options = loadOptions('authentication');

const baseUrl = getBaseUrl();
const credentials = getCredentials();

export default function () {
  login(baseUrl, credentials);
  sleep(1);
}
