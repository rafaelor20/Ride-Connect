import http from 'k6/http';
import { check } from 'k6';

export function login(baseUrl, credentials) {
  const response = http.post(`${baseUrl}/auth/sign-in`, JSON.stringify(credentials), {
    headers: { 'Content-Type': 'application/json' },
    tags: { endpoint: 'auth-sign-in' },
  });

  const loggedIn = check(response, {
    'sign-in returned 200': (result) => result.status === 200,
    'sign-in returned a token': (result) => Boolean(result.json('token')),
  });

  if (!loggedIn) {
    throw new Error(`Unable to authenticate: HTTP ${response.status} ${response.body}`);
  }

  return response.json('token');
}

export function authHeaders(token) {
  return {
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
  };
}

export function checkStatus(response, expectedStatus, name) {
  return check(response, {
    [`${name} returned ${expectedStatus}`]: (result) => result.status === expectedStatus,
  });
}
