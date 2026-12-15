import axios from 'axios';
import { Client } from '@googlemaps/google-maps-services-js';
import { shouldUseFreeMapsMode, estimateRoute, clearGeocodeCache } from '@/services/ride-service/maps-provider';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('maps-provider', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetAllMocks();
    clearGeocodeCache();
    process.env = { ...originalEnv };
    delete process.env.GOOGLE_API_KEY;
    delete process.env.MAPS_PROVIDER;
    delete process.env.DEMO_MODE;
    delete process.env.LOAD_TEST_MODE;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe('shouldUseFreeMapsMode', () => {
    it('returns true when GOOGLE_API_KEY is missing or empty', () => {
      expect(shouldUseFreeMapsMode()).toBe(true);

      process.env.GOOGLE_API_KEY = '   ';
      expect(shouldUseFreeMapsMode()).toBe(true);
    });

    it('returns true when GOOGLE_API_KEY is a known placeholder', () => {
      process.env.GOOGLE_API_KEY = 'sua_chave_google_aqui';
      expect(shouldUseFreeMapsMode()).toBe(true);

      process.env.GOOGLE_API_KEY = 'your_actual_google_api_key';
      expect(shouldUseFreeMapsMode()).toBe(true);
    });

    it('returns true when DEMO_MODE=true or MAPS_PROVIDER=free even with a key', () => {
      process.env.GOOGLE_API_KEY = 'AIzaSyRealLookingKey123';
      process.env.DEMO_MODE = 'true';
      expect(shouldUseFreeMapsMode()).toBe(true);

      delete process.env.DEMO_MODE;
      process.env.MAPS_PROVIDER = 'free';
      expect(shouldUseFreeMapsMode()).toBe(true);
    });

    it('returns false when a valid GOOGLE_API_KEY is configured and demo flags are off', () => {
      process.env.GOOGLE_API_KEY = 'AIzaSyRealLookingKey123';
      expect(shouldUseFreeMapsMode()).toBe(false);
    });

    it('returns true when LOAD_TEST_MODE=true', () => {
      process.env.GOOGLE_API_KEY = 'AIzaSyRealLookingKey123';
      process.env.LOAD_TEST_MODE = 'true';

      expect(shouldUseFreeMapsMode()).toBe(true);
    });
  });

  describe('estimateRoute in free/demo mode', () => {
    it('geocodes via Nominatim and calculates route via OSRM', async () => {
      process.env.GOOGLE_API_KEY = 'sua_chave_google_aqui';

      mockedAxios.get
        .mockResolvedValueOnce({ data: [{ lat: '-23.5650', lon: '-46.6512' }] })
        .mockResolvedValueOnce({ data: [{ lat: '-23.5874', lon: '-46.6576' }] })
        .mockResolvedValueOnce({
          data: {
            code: 'Ok',
            routes: [{ distance: 4500, duration: 720 }],
          },
        });

      const fakeGoogleClient = {
        geocode: jest.fn(),
        distancematrix: jest.fn(),
      } as unknown as Client;

      const result = await estimateRoute(
        'Av. Paulista, 1000, São Paulo',
        'Parque Ibirapuera, São Paulo',
        fakeGoogleClient,
      );

      expect(fakeGoogleClient.geocode).not.toHaveBeenCalled();
      expect(fakeGoogleClient.distancematrix).not.toHaveBeenCalled();
      expect(result.originLocation).toEqual({ lat: -23.565, lng: -46.6512 });
      expect(result.destinationLocation).toEqual({ lat: -23.5874, lng: -46.6576 });
      expect(result.distanceInMeters).toBe(4500);
      expect(result.durationInSeconds).toBe(720);
      expect(result.routeResponse).toEqual(
        expect.objectContaining({
          provider: 'free-demo',
          geocoding: 'nominatim',
          routing: 'osrm',
        }),
      );
    });

    it('falls back to deterministic coordinates and Haversine when external APIs fail', async () => {
      mockedAxios.get.mockRejectedValue(new Error('Network unavailable'));

      const fakeGoogleClient = {
        geocode: jest.fn(),
        distancematrix: jest.fn(),
      } as unknown as Client;

      const result = await estimateRoute('Rua A, 100, São Paulo', 'Rua B, 200, São Paulo', fakeGoogleClient);

      expect(fakeGoogleClient.geocode).not.toHaveBeenCalled();
      expect(typeof result.originLocation.lat).toBe('number');
      expect(typeof result.originLocation.lng).toBe('number');
      expect(typeof result.destinationLocation.lat).toBe('number');
      expect(typeof result.destinationLocation.lng).toBe('number');
      expect(result.distanceInMeters).toBeGreaterThanOrEqual(4000);
      expect(result.durationInSeconds).toBeGreaterThan(0);
      expect(result.routeResponse).toEqual(
        expect.objectContaining({
          provider: 'free-demo',
          geocoding: 'fallback',
          routing: 'haversine',
        }),
      );
    });

    it('does not call external APIs in load-test mode', async () => {
      process.env.LOAD_TEST_MODE = 'true';

      const fakeGoogleClient = {
        geocode: jest.fn(),
        distancematrix: jest.fn(),
      } as unknown as Client;

      const result = await estimateRoute('Rua A, 100, São Paulo', 'Rua B, 200, São Paulo', fakeGoogleClient);

      expect(mockedAxios.get).not.toHaveBeenCalled();
      expect(fakeGoogleClient.geocode).not.toHaveBeenCalled();
      expect(fakeGoogleClient.distancematrix).not.toHaveBeenCalled();
      expect(result.routeResponse).toEqual(
        expect.objectContaining({
          provider: 'free-demo',
          geocoding: 'fallback',
          routing: 'haversine',
        }),
      );
    });
  });

  describe('estimateRoute in Google Maps mode', () => {
    it('throws a clear message mentioning Geocoding API and Distance Matrix API on REQUEST_DENIED', async () => {
      process.env.GOOGLE_API_KEY = 'AIzaSyRealLookingKey123';

      const fakeGoogleClient = {
        geocode: jest.fn().mockResolvedValue({
          data: {
            status: 'REQUEST_DENIED',
            error_message: 'This API project is not authorized to use this API.',
            results: [],
          },
        }),
        distancematrix: jest.fn(),
      } as unknown as Client;

      await expect(estimateRoute('Origem A', 'Destino B', fakeGoogleClient)).rejects.toThrow(
        /Geocoding API.*Distance Matrix API/i,
      );
    });

    it('throws a clear message when Google Geocoding returns empty results', async () => {
      process.env.GOOGLE_API_KEY = 'AIzaSyRealLookingKey123';

      const fakeGoogleClient = {
        geocode: jest.fn().mockResolvedValue({
          data: {
            status: 'ZERO_RESULTS',
            results: [],
          },
        }),
        distancematrix: jest.fn(),
      } as unknown as Client;

      await expect(estimateRoute('Endereco Inexistente XYZ', 'Destino B', fakeGoogleClient)).rejects.toThrow(
        /Could not find coordinates/i,
      );
    });
  });
});
