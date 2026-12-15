import axios from 'axios';
import { Client } from '@googlemaps/google-maps-services-js';
import { CircuitBreaker, withRetryBackoff } from '@/utils/resilience';

const nominatimBreaker = new CircuitBreaker({
  name: 'nominatim-geocoding',
  failureThreshold: Number(process.env.CB_FAILURE_THRESHOLD) || 3,
  cooldownMs: Number(process.env.CB_COOLDOWN_MS) || 15000,
});

const osrmBreaker = new CircuitBreaker({
  name: 'osrm-routing',
  failureThreshold: Number(process.env.CB_FAILURE_THRESHOLD) || 3,
  cooldownMs: Number(process.env.CB_COOLDOWN_MS) || 15000,
});

function getExternalTimeoutMs(): number {
  const configured = Number(process.env.EXTERNAL_API_TIMEOUT_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : 2500;
}

function getExternalMaxRetries(): number {
  const configured = Number(process.env.EXTERNAL_API_MAX_RETRIES);
  return Number.isFinite(configured) && configured >= 0 ? configured : 1;
}

export function getMapsResilienceMetrics() {
  return {
    nominatim: nominatimBreaker.getMetrics(),
    osrm: osrmBreaker.getMetrics(),
    timeoutMs: getExternalTimeoutMs(),
    maxRetries: getExternalMaxRetries(),
  };
}

export function resetMapsCircuitBreakers(): void {
  nominatimBreaker.reset();
  osrmBreaker.reset();
}

export type Coordinates = {
  lat: number;
  lng: number;
};

export type RouteEstimateResult = {
  originLocation: Coordinates;
  destinationLocation: Coordinates;
  distanceInMeters: number;
  durationInSeconds: number;
  routeResponse: unknown;
};

const PLACEHOLDER_API_KEYS = new Set([
  '',
  'sua_chave_google_aqui',
  'your_actual_google_api_key',
  'your_google_api_key',
  'changeme',
]);

const KNOWN_LANDMARKS: Array<{ keyword: string; coords: Coordinates }> = [
  { keyword: 'paulista', coords: { lat: -23.565, lng: -46.6512 } },
  { keyword: 'ibirapuera', coords: { lat: -23.5874, lng: -46.6576 } },
  { keyword: 'guarulhos', coords: { lat: -23.4356, lng: -46.4731 } },
  { keyword: 'faria lima', coords: { lat: -23.5747, lng: -46.6873 } },
  { keyword: 'congonhas', coords: { lat: -23.6261, lng: -46.6564 } },
  { keyword: 'pinheiros', coords: { lat: -23.5667, lng: -46.7019 } },
  { keyword: 'se', coords: { lat: -23.5505, lng: -46.6333 } },
];

const MAX_GEOCODE_CACHE_ENTRIES = 1000;
const GEOCODE_CACHE_TTL_MS = 30 * 60 * 1000;
const geocodeCache = new Map<string, { coords: Coordinates; expiresAt: number }>();

function getCachedGeocode(cacheKey: string): Coordinates | null {
  const entry = geocodeCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    geocodeCache.delete(cacheKey);
    return null;
  }
  return entry.coords;
}

function setCachedGeocode(cacheKey: string, coords: Coordinates): void {
  if (geocodeCache.size >= MAX_GEOCODE_CACHE_ENTRIES) {
    const oldestKey = geocodeCache.keys().next().value;
    if (oldestKey !== undefined) {
      geocodeCache.delete(oldestKey);
    }
  }
  geocodeCache.set(cacheKey, { coords, expiresAt: Date.now() + GEOCODE_CACHE_TTL_MS });
}

export function clearGeocodeCache(): void {
  geocodeCache.clear();
}

export function shouldUseFreeMapsMode(): boolean {
  const loadTestMode = (process.env.LOAD_TEST_MODE || '').trim().toLowerCase();
  if (loadTestMode === 'true') {
    return true;
  }

  const demoMode = (process.env.DEMO_MODE || '').trim().toLowerCase();
  if (demoMode === 'true') {
    return true;
  }

  const mapsProvider = (process.env.MAPS_PROVIDER || '').trim().toLowerCase();
  if (mapsProvider === 'free' || mapsProvider === 'demo' || mapsProvider === 'osm') {
    return true;
  }

  const apiKey = (process.env.GOOGLE_API_KEY || '').trim();
  return !apiKey || PLACEHOLDER_API_KEYS.has(apiKey.toLowerCase());
}

export function logMapsProviderMode(): void {
  if (shouldUseFreeMapsMode()) {
    /* eslint-disable-next-line no-console */
    console.log(
      'Maps provider: Free/Demo mode (OpenStreetMap Nominatim + OSRM with local fallback). Set GOOGLE_API_KEY to use Google Maps.',
    );
    return;
  }

  /* eslint-disable-next-line no-console */
  console.log('Maps provider: Google Maps (Geocoding API + Distance Matrix API).');
}

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function getFallbackCoordinates(address: string): Coordinates {
  const normalized = normalizeText(address);

  for (const landmark of KNOWN_LANDMARKS) {
    if (normalized.includes(landmark.keyword)) {
      return landmark.coords;
    }
  }

  const hash = hashString(normalized);
  const latOffset = ((hash % 1600) - 800) / 10000;
  const lngOffset = (((hash >>> 12) % 1600) - 800) / 10000;

  return {
    lat: Number((-23.5505 + latOffset).toFixed(6)),
    lng: Number((-46.6333 + lngOffset).toFixed(6)),
  };
}

async function geocodeWithNominatim(
  address: string,
): Promise<{ coords: Coordinates; source: 'nominatim' | 'fallback' }> {
  const cacheKey = normalizeText(address);
  const cached = getCachedGeocode(cacheKey);
  if (cached) {
    return { coords: cached, source: 'nominatim' };
  }

  try {
    const nominatimBaseUrl = (process.env.NOMINATIM_BASE_URL || 'https://nominatim.openstreetmap.org').replace(
      /\/$/,
      '',
    );
    const response = await nominatimBreaker.execute(() =>
      withRetryBackoff(
        () =>
          axios.get(`${nominatimBaseUrl}/search`, {
            params: {
              format: 'json',
              limit: 1,
              q: address,
            },
            headers: {
              'User-Agent': 'RideConnect/1.0 (demo-routing)',
              'Accept-Language': 'pt-BR,en',
            },
            timeout: getExternalTimeoutMs(),
          }),
        { maxRetries: getExternalMaxRetries(), baseDelayMs: 100, maxDelayMs: 500 },
      ),
    );

    const firstResult = Array.isArray(response.data) ? response.data[0] : null;
    const lat = firstResult ? Number(firstResult.lat) : NaN;
    const lng = firstResult ? Number(firstResult.lon) : NaN;

    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      const coords = { lat, lng };
      setCachedGeocode(cacheKey, coords);
      return { coords, source: 'nominatim' };
    }
  } catch {
    // Fallback below handles network errors, timeouts, or open circuit transparently
  }

  return { coords: getFallbackCoordinates(address), source: 'fallback' };
}

function calculateHaversineMeters(origin: Coordinates, destination: Coordinates): number {
  const earthRadiusMeters = 6371000;
  const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

  const dLat = toRadians(destination.lat - origin.lat);
  const dLng = toRadians(destination.lng - origin.lng);
  const lat1 = toRadians(origin.lat);
  const lat2 = toRadians(destination.lat);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return earthRadiusMeters * c;
}

function calculateFallbackRoute(
  origin: Coordinates,
  destination: Coordinates,
  usedFallbackGeocoding: boolean,
): { distanceInMeters: number; durationInSeconds: number } {
  const straightLineMeters = calculateHaversineMeters(origin, destination);
  let roadDistanceMeters = Math.round(straightLineMeters * 1.3);

  if (usedFallbackGeocoding && roadDistanceMeters < 4500) {
    roadDistanceMeters = 6500;
  } else if (roadDistanceMeters < 1000) {
    roadDistanceMeters = 1000;
  }

  const averageSpeedKmh = 30;
  const durationInSeconds = Math.max(120, Math.round((roadDistanceMeters / 1000 / averageSpeedKmh) * 3600));

  return {
    distanceInMeters: roadDistanceMeters,
    durationInSeconds,
  };
}

async function estimateWithFreeProvider(origin: string, destination: string): Promise<RouteEstimateResult> {
  if ((process.env.LOAD_TEST_MODE || '').trim().toLowerCase() === 'true') {
    const originLocation = getFallbackCoordinates(origin);
    const destinationLocation = getFallbackCoordinates(destination);
    const fallbackRoute = calculateFallbackRoute(originLocation, destinationLocation, true);

    return {
      originLocation,
      destinationLocation,
      distanceInMeters: fallbackRoute.distanceInMeters,
      durationInSeconds: fallbackRoute.durationInSeconds,
      routeResponse: {
        provider: 'free-demo',
        geocoding: 'fallback',
        routing: 'haversine',
      },
    };
  }

  const originGeo = await geocodeWithNominatim(origin);
  const destinationGeo = await geocodeWithNominatim(destination);

  const geocodingSource =
    originGeo.source === 'nominatim' && destinationGeo.source === 'nominatim' ? 'nominatim' : 'fallback';

  const originLocation = originGeo.coords;
  let destinationLocation = destinationGeo.coords;

  if (
    geocodingSource === 'fallback' &&
    originLocation.lat === destinationLocation.lat &&
    originLocation.lng === destinationLocation.lng
  ) {
    destinationLocation = {
      lat: Number((destinationLocation.lat + 0.045).toFixed(6)),
      lng: Number((destinationLocation.lng + 0.035).toFixed(6)),
    };
  }

  try {
    const osrmBaseUrl = (process.env.OSRM_BASE_URL || 'https://router.project-osrm.org').replace(/\/$/, '');
    const osrmUrl = `${osrmBaseUrl}/route/v1/driving/${originLocation.lng},${originLocation.lat};${destinationLocation.lng},${destinationLocation.lat}`;
    const osrmResponse = await osrmBreaker.execute(() =>
      withRetryBackoff(
        () =>
          axios.get(osrmUrl, {
            params: { overview: 'false' },
            timeout: getExternalTimeoutMs(),
          }),
        { maxRetries: getExternalMaxRetries(), baseDelayMs: 100, maxDelayMs: 500 },
      ),
    );

    const route = osrmResponse.data?.routes?.[0];
    if (route && typeof route.distance === 'number' && route.distance > 0) {
      return {
        originLocation,
        destinationLocation,
        distanceInMeters: Math.round(route.distance),
        durationInSeconds: Math.max(60, Math.round(route.duration || 0)),
        routeResponse: {
          provider: 'free-demo',
          geocoding: geocodingSource,
          routing: 'osrm',
          osrm: osrmResponse.data,
        },
      };
    }
  } catch {
    // Fallback to Haversine below if OSRM is slow, unavailable, or circuit is OPEN
  }

  const fallbackRoute = calculateFallbackRoute(originLocation, destinationLocation, geocodingSource === 'fallback');

  return {
    originLocation,
    destinationLocation,
    distanceInMeters: fallbackRoute.distanceInMeters,
    durationInSeconds: fallbackRoute.durationInSeconds,
    routeResponse: {
      provider: 'free-demo',
      geocoding: geocodingSource,
      routing: 'haversine',
    },
  };
}

type GoogleStatusResponse = {
  status?: string;
  error_message?: string;
};

type GoogleAxiosError = {
  response?: {
    data?: GoogleStatusResponse;
  };
};

function assertGoogleStatus(data: GoogleStatusResponse | undefined, apiName: string): void {
  const status = data?.status;
  if (!status || status === 'OK') {
    return;
  }

  if (status === 'REQUEST_DENIED') {
    const detail = data?.error_message ? ` (${data.error_message})` : '';
    throw new Error(
      `Google ${apiName} denied the request${detail}. Verify your GOOGLE_API_KEY and ensure both Geocoding API and Distance Matrix API are enabled in Google Cloud Console.`,
    );
  }

  if (status === 'OVER_QUERY_LIMIT') {
    throw new Error(
      `Google ${apiName} quota exceeded. Check billing/quotas in Google Cloud Console or unset GOOGLE_API_KEY to use Free/Demo mode.`,
    );
  }
}

function normalizeGoogleError(error: unknown): Error {
  const responseData = (error as GoogleAxiosError)?.response?.data;
  if (responseData?.status === 'REQUEST_DENIED') {
    const detail = responseData.error_message ? ` (${responseData.error_message})` : '';
    return new Error(
      `Google Maps API denied the request${detail}. Verify your GOOGLE_API_KEY and ensure both Geocoding API and Distance Matrix API are enabled in Google Cloud Console.`,
    );
  }
  return error instanceof Error ? error : new Error(String(error));
}

async function estimateWithGoogleMaps(
  origin: string,
  destination: string,
  googleClient: Client,
): Promise<RouteEstimateResult> {
  const apiKey = (process.env.GOOGLE_API_KEY || '').trim();

  try {
    const [originGeo, destinationGeo] = await Promise.all([
      googleClient.geocode({ params: { address: origin, key: apiKey } }),
      googleClient.geocode({ params: { address: destination, key: apiKey } }),
    ]);

    assertGoogleStatus(originGeo?.data as GoogleStatusResponse | undefined, 'Geocoding API');
    assertGoogleStatus(destinationGeo?.data as GoogleStatusResponse | undefined, 'Geocoding API');

    const originResult = originGeo?.data?.results?.[0];
    if (!originResult?.geometry?.location) {
      throw new Error(
        `Could not find coordinates for origin "${origin}" via Google Geocoding API. Check the address or try a more specific location.`,
      );
    }

    const destinationResult = destinationGeo?.data?.results?.[0];
    if (!destinationResult?.geometry?.location) {
      throw new Error(
        `Could not find coordinates for destination "${destination}" via Google Geocoding API. Check the address or try a more specific location.`,
      );
    }

    const originLocation = originResult.geometry.location;
    const destinationLocation = destinationResult.geometry.location;

    const distanceMatrix = await googleClient.distancematrix({
      params: {
        origins: [`${originLocation.lat},${originLocation.lng}`],
        destinations: [`${destinationLocation.lat},${destinationLocation.lng}`],
        key: apiKey,
      },
    });

    assertGoogleStatus(distanceMatrix?.data as GoogleStatusResponse | undefined, 'Distance Matrix API');

    const distanceInfo = distanceMatrix?.data?.rows?.[0]?.elements?.[0];
    if (
      !distanceInfo ||
      (distanceInfo.status && distanceInfo.status !== 'OK') ||
      !distanceInfo.distance ||
      !distanceInfo.duration
    ) {
      throw new Error(
        `Could not calculate route between "${origin}" and "${destination}" via Google Distance Matrix API (status: ${
          distanceInfo?.status || 'UNKNOWN'
        }).`,
      );
    }

    return {
      originLocation,
      destinationLocation,
      distanceInMeters: distanceInfo.distance.value,
      durationInSeconds: distanceInfo.duration.value,
      routeResponse: distanceMatrix.data,
    };
  } catch (error) {
    throw normalizeGoogleError(error);
  }
}

export async function estimateRoute(
  origin: string,
  destination: string,
  googleClient: Client,
): Promise<RouteEstimateResult> {
  if (shouldUseFreeMapsMode()) {
    return estimateWithFreeProvider(origin, destination);
  }

  return estimateWithGoogleMaps(origin, destination, googleClient);
}
