const profiles = {
  smoke: [
    { duration: '10s', target: 1 },
    { duration: '20s', target: 5 },
    { duration: '10s', target: 0 },
  ],
  baseline: [
    { duration: '30s', target: 10 },
    { duration: '1m', target: 50 },
    { duration: '1m', target: 100 },
    { duration: '30s', target: 0 },
  ],
  stress: [
    { duration: '30s', target: 25 },
    { duration: '1m', target: 100 },
    { duration: '2m', target: 300 },
    { duration: '30s', target: 0 },
  ],
};

function resolveStages() {
  const profile = __ENV.LOAD_TEST_PROFILE || 'smoke';
  const stages = profiles[profile];

  if (!stages) {
    throw new Error(`Unknown LOAD_TEST_PROFILE "${profile}". Use smoke, baseline, or stress.`);
  }

  return stages;
}

export function loadOptions(name) {
  return {
    scenarios: {
      [name]: {
        executor: 'ramping-vus',
        startVUs: 0,
        stages: resolveStages(),
        gracefulRampDown: '30s',
      },
    },
    thresholds: {
      http_req_failed: ['rate<0.01'],
      http_req_duration: ['p(95)<500'],
    },
  };
}

export function getBaseUrl() {
  return (__ENV.BASE_URL || 'http://localhost:8080/api').replace(/\/$/, '');
}

export function getCredentials() {
  return {
    email: __ENV.LOAD_TEST_EMAIL || 'user@test.com',
    password: __ENV.LOAD_TEST_PASSWORD || 'qwerasdf',
  };
}
