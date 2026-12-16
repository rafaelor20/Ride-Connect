import { faker } from '@faker-js/faker';
import httpStatus from 'http-status';
import supertest from 'supertest';
import { cleanDb, generateValidToken } from '../helpers';
import { createCustomer, createDestination, createDriver, createOrigin, createReview, createRide } from '../factories';
import app, { init, close } from '@/app';

// eslint-disable-next-line no-var
var geocodeMock: jest.Mock;
// eslint-disable-next-line no-var
var distanceMatrixMock: jest.Mock;

jest.mock('@googlemaps/google-maps-services-js', () => {
  geocodeMock = jest.fn();
  distanceMatrixMock = jest.fn();

  return {
    __esModule: true,
    Client: jest.fn().mockImplementation(() => ({
      geocode: geocodeMock,
      distancematrix: distanceMatrixMock,
    })),
  };
});

const originalGoogleApiKey = process.env.GOOGLE_API_KEY;
const originalDemoMode = process.env.DEMO_MODE;
const originalMapsProvider = process.env.MAPS_PROVIDER;

beforeAll(async () => {
  await init();
});

beforeEach(async () => {
  await cleanDb();
  geocodeMock.mockReset();
  distanceMatrixMock.mockReset();
  process.env.GOOGLE_API_KEY = 'test_valid_google_api_key';
  delete process.env.DEMO_MODE;
  delete process.env.MAPS_PROVIDER;
});

afterAll(async () => {
  process.env.GOOGLE_API_KEY = originalGoogleApiKey;
  process.env.DEMO_MODE = originalDemoMode;
  process.env.MAPS_PROVIDER = originalMapsProvider;
  await close();
});

const server = supertest(app);

describe('POST /ride/estimate', () => {
  it('should respond with status 401 when token is not provided', async () => {
    const response = await server.post('/ride/estimate').send({
      origin: faker.address.streetName(),
      destination: faker.address.streetName(),
    });

    expect(response.status).toBe(httpStatus.UNAUTHORIZED);
  });

  it('should respond with status 400 when origin is not provided', async () => {
    const token = await generateValidToken();
    const response = await server.post('/ride/estimate').set('Authorization', `Bearer ${token}`).send({
      destination: faker.address.streetName(),
    });

    expect(response.status).toBe(httpStatus.BAD_REQUEST);
  });

  it('should respond with status 400 when destination is not provided', async () => {
    const token = await generateValidToken();
    const response = await server.post('/ride/estimate').set('Authorization', `Bearer ${token}`).send({
      origin: faker.address.streetName(),
    });

    expect(response.status).toBe(httpStatus.BAD_REQUEST);
  });

  it('should respond with status 200 when all parameters are provided', async () => {
    const token = await generateValidToken();
    await createDriver({ minKm: 1 });

    // Mock the external service responses
    const mockOriginGeo = {
      data: {
        results: [
          {
            geometry: { location: { lat: -10.9333, lng: -37.0667 } },
          },
        ],
      },
    };
    const mockDestinationGeo = {
      data: {
        results: [
          {
            geometry: { location: { lat: -10.9167, lng: -37.05 } },
          },
        ],
      },
    };
    const mockDistanceMatrix = {
      data: {
        rows: [
          {
            elements: [
              {
                distance: { text: '5 km', value: 5000 },
                duration: { text: '10 mins', value: 600 },
              },
            ],
          },
        ],
      },
    };

    // Mock the behavior of external APIs
    geocodeMock.mockResolvedValueOnce(mockOriginGeo).mockResolvedValueOnce(mockDestinationGeo);
    distanceMatrixMock.mockResolvedValue(mockDistanceMatrix);

    const response = await server.post('/ride/estimate').set('Authorization', `Bearer ${token}`).send({
      origin: faker.address.streetName(),
      destination: faker.address.streetName(),
    });

    expect(response.status).toBe(httpStatus.OK);
    expect(response.body).toEqual(
      expect.objectContaining({
        origin: expect.objectContaining({
          latitude: expect.any(Number),
          longitude: expect.any(Number),
        }),
        destination: expect.objectContaining({
          latitude: expect.any(Number),
          longitude: expect.any(Number),
        }),
        distance: expect.any(Number),
        duration: expect.any(Number),
        options: expect.arrayContaining([
          expect.objectContaining({
            id: expect.any(Number),
            name: expect.any(String),
            description: expect.any(String),
            vehicle: expect.any(String),
            review: expect.any(Array),
            value: expect.any(String),
          }),
        ]),
      }),
    );
  });

  it('should use free/demo fallback and respond with status 200 when GOOGLE_API_KEY is a placeholder', async () => {
    process.env.GOOGLE_API_KEY = 'sua_chave_google_aqui';
    const token = await generateValidToken();
    await createDriver({ minKm: 1 });

    const response = await server.post('/ride/estimate').set('Authorization', `Bearer ${token}`).send({
      origin: 'Av. Paulista, 1000, São Paulo',
      destination: 'Parque Ibirapuera, São Paulo',
    });

    expect(geocodeMock).not.toHaveBeenCalled();
    expect(distanceMatrixMock).not.toHaveBeenCalled();
    expect(response.status).toBe(httpStatus.OK);
    expect(response.body).toEqual(
      expect.objectContaining({
        origin: expect.objectContaining({
          latitude: expect.any(Number),
          longitude: expect.any(Number),
        }),
        destination: expect.objectContaining({
          latitude: expect.any(Number),
          longitude: expect.any(Number),
        }),
        distance: expect.any(Number),
        duration: expect.any(Number),
        options: expect.arrayContaining([
          expect.objectContaining({
            id: expect.any(Number),
            name: expect.any(String),
            value: expect.any(String),
          }),
        ]),
      }),
    );
  });

  it('should respond with status 400 and clear error message when Google API returns REQUEST_DENIED', async () => {
    process.env.GOOGLE_API_KEY = 'test_valid_google_api_key';
    const token = await generateValidToken();
    await createDriver({ minKm: 1 });

    geocodeMock.mockResolvedValueOnce({
      data: {
        status: 'REQUEST_DENIED',
        error_message: 'API key not authorized',
        results: [],
      },
    });

    const response = await server.post('/ride/estimate').set('Authorization', `Bearer ${token}`).send({
      origin: 'Av. Paulista, 1000, São Paulo',
      destination: 'Parque Ibirapuera, São Paulo',
    });

    expect(response.status).toBe(httpStatus.BAD_REQUEST);
    expect(response.text).toMatch(/Geocoding API.*Distance Matrix API/i);
  });

  describe('query limit', () => {
    const mock5KmRoute = () => {
      geocodeMock
        .mockResolvedValueOnce({
          data: { results: [{ geometry: { location: { lat: -10.9333, lng: -37.0667 } } }] },
        })
        .mockResolvedValueOnce({
          data: { results: [{ geometry: { location: { lat: -10.9167, lng: -37.05 } } }] },
        });
      distanceMatrixMock.mockResolvedValue({
        data: {
          rows: [
            {
              elements: [
                {
                  distance: { text: '5 km', value: 5000 },
                  duration: { text: '10 mins', value: 600 },
                },
              ],
            },
          ],
        },
      });
    };

    it('should return at most 10 cheapest eligible drivers by default when more than 10 exist', async () => {
      const token = await generateValidToken();
      // Create 2 ineligible drivers with very low price to verify filtering happens before limit
      await createDriver({ minKm: 50, pricePerKmInCents: 10 });
      await createDriver({ minKm: 20, pricePerKmInCents: 20 });

      // Create 15 eligible drivers with known prices (100..1500)
      for (let i = 15; i >= 1; i--) {
        await createDriver({ minKm: 1, pricePerKmInCents: i * 100 });
      }

      mock5KmRoute();

      const response = await server.post('/ride/estimate').set('Authorization', `Bearer ${token}`).send({
        origin: 'Origin A',
        destination: 'Destination B',
      });

      expect(response.status).toBe(httpStatus.OK);
      expect(response.body.options).toHaveLength(10);
      // 5 km * (100..1000 cents/km) => 5.00 .. 50.00
      expect(response.body.options[0].value).toBe('5.00');
      expect(response.body.options[9].value).toBe('50.00');
    });

    it('should respect custom limit query parameter on POST /ride/estimate', async () => {
      const token = await generateValidToken();
      for (let i = 1; i <= 15; i++) {
        await createDriver({ minKm: 1, pricePerKmInCents: i * 100 });
      }

      mock5KmRoute();
      const response3 = await server.post('/ride/estimate?limit=3').set('Authorization', `Bearer ${token}`).send({
        origin: 'Origin A',
        destination: 'Destination B',
      });

      expect(response3.status).toBe(httpStatus.OK);
      expect(response3.body.options).toHaveLength(3);
      expect(response3.body.options.map((o: { value: string }) => o.value)).toEqual(['5.00', '10.00', '15.00']);

      mock5KmRoute();
      const response12 = await server.post('/ride/estimate?limit=12').set('Authorization', `Bearer ${token}`).send({
        origin: 'Origin A',
        destination: 'Destination B',
      });

      expect(response12.status).toBe(httpStatus.OK);
      expect(response12.body.options).toHaveLength(12);
    });

    it('should also bound driver reviews by the query limit on POST /ride/estimate', async () => {
      const customer = await createCustomer();
      const token = await generateValidToken(customer);
      const driver = await createDriver({ minKm: 1, pricePerKmInCents: 100 });
      const origin = await createOrigin();
      const destination = await createDestination();

      for (let i = 0; i < 12; i++) {
        const ride = await createRide({
          customerId: customer.id,
          driverId: driver.id,
          originId: origin.id,
          destinationId: destination.id,
        });
        await createReview({ rideId: ride.id, rating: 5, comment: `Review ${i}` });
      }

      mock5KmRoute();
      const defaultRes = await server.post('/ride/estimate').set('Authorization', `Bearer ${token}`).send({
        origin: 'Origin A',
        destination: 'Destination B',
      });
      expect(defaultRes.status).toBe(httpStatus.OK);
      expect(defaultRes.body.options[0].review).toHaveLength(10);

      mock5KmRoute();
      const limitedRes = await server.post('/ride/estimate?limit=2').set('Authorization', `Bearer ${token}`).send({
        origin: 'Origin A',
        destination: 'Destination B',
      });
      expect(limitedRes.status).toBe(httpStatus.OK);
      expect(limitedRes.body.options[0].review).toHaveLength(2);
    });

    it.each(['0', '-1', 'abc', '1.5', ''])(
      'should respond with status 400 when limit is invalid ("%s") on POST /ride/estimate',
      async (invalidLimit) => {
        const token = await generateValidToken();

        const response = await server
          .post(`/ride/estimate?limit=${invalidLimit}`)
          .set('Authorization', `Bearer ${token}`)
          .send({
            origin: 'Origin A',
            destination: 'Destination B',
          });

        expect(response.status).toBe(httpStatus.BAD_REQUEST);
        expect(response.body.name).toBe('InvalidDataError');
        expect(geocodeMock).not.toHaveBeenCalled();
      },
    );
  });
});

describe('PATCH /ride/confirm', () => {
  it('should respond with status 401 when token is not provided', async () => {
    const response = await server.patch('/ride/confirm').send({
      origin: faker.address.streetName(),
      destination: faker.address.streetName(),
      distance: faker.datatype.number(),
      duration: faker.random.words(),
      driver: {
        id: faker.datatype.number(),
        name: faker.name.findName(),
      },
      value: faker.datatype.number(),
    });

    expect(response.status).toBe(httpStatus.UNAUTHORIZED);
  });

  it('should respond with status 400 when origin is not provided', async () => {
    const customer = await createCustomer();
    const token = await generateValidToken(customer);
    const driver = await createDriver();
    const response = await server
      .patch('/ride/confirm')
      .set('Authorization', `Bearer ${token}`)
      .send({
        destination: faker.address.streetName(),
        distance: faker.datatype.number(),
        duration: faker.random.words(),
        driver: {
          id: driver.id,
          name: driver.name,
        },
        value: faker.datatype.number(),
      });

    expect(response.status).toBe(httpStatus.BAD_REQUEST);
  });

  it('should respond with status 400 when destination is not provided', async () => {
    const customer = await createCustomer();
    const token = await generateValidToken(customer);
    const driver = await createDriver();
    const response = await server
      .patch('/ride/confirm')
      .set('Authorization', `Bearer ${token}`)
      .send({
        origin: faker.address.streetName(),
        distance: faker.datatype.number(),
        duration: faker.random.words(),
        driver: {
          id: driver.id,
          name: driver.name,
        },
        value: faker.datatype.number(),
      });

    expect(response.status).toBe(httpStatus.BAD_REQUEST);
  });

  it('should respond with status 400 when origin is equal to destination', async () => {
    const customer = await createCustomer();
    const token = await generateValidToken(customer);
    const driver = await createDriver();
    const origin = faker.address.streetName();
    const response = await server
      .patch('/ride/confirm')
      .set('Authorization', `Bearer ${token}`)
      .send({
        origin: origin,
        destination: origin,
        distance: faker.datatype.number(),
        duration: faker.random.words(),
        driver: {
          id: driver.id,
          name: driver.name,
        },
        value: faker.datatype.number(),
      });

    expect(response.status).toBe(httpStatus.BAD_REQUEST);
  });

  it('should respond with status 400 when distance is not provided', async () => {
    const customer = await createCustomer();
    const token = await generateValidToken(customer);
    const driver = await createDriver();
    const response = await server
      .patch('/ride/confirm')
      .set('Authorization', `Bearer ${token}`)
      .send({
        origin: faker.address.streetName(),
        destination: faker.address.streetName(),
        duration: faker.random.words(),
        driver: {
          id: driver.id,
          name: driver.name,
        },
        value: faker.datatype.number(),
      });

    expect(response.status).toBe(httpStatus.BAD_REQUEST);
  });

  it('should respond with status 400 when duration is not provided', async () => {
    const customer = await createCustomer();
    const token = await generateValidToken(customer);
    const driver = await createDriver();
    const response = await server
      .patch('/ride/confirm')
      .set('Authorization', `Bearer ${token}`)
      .send({
        origin: faker.address.streetName(),
        destination: faker.address.streetName(),
        distance: faker.datatype.number(),
        driver: {
          id: driver.id,
          name: driver.name,
        },
        value: faker.datatype.number(),
      });

    expect(response.status).toBe(httpStatus.BAD_REQUEST);
  });

  it('should respond with status 400 when driver is not provided', async () => {
    const customer = await createCustomer();
    const token = await generateValidToken(customer);
    await createDriver();
    const response = await server.patch('/ride/confirm').set('Authorization', `Bearer ${token}`).send({
      origin: faker.address.streetName(),
      destination: faker.address.streetName(),
      distance: faker.datatype.number(),
      duration: faker.random.words(),
      value: faker.datatype.number(),
    });

    expect(response.status).toBe(httpStatus.BAD_REQUEST);
  });

  it('should respond with status 400 when value is not provided', async () => {
    const customer = await createCustomer();
    const token = await generateValidToken(customer);
    const driver = await createDriver();
    const response = await server
      .patch('/ride/confirm')
      .set('Authorization', `Bearer ${token}`)
      .send({
        origin: faker.address.streetName(),
        destination: faker.address.streetName(),
        distance: faker.datatype.number(),
        duration: faker.random.words(),
        driver: {
          id: driver.id,
          name: driver.name,
        },
      });

    expect(response.status).toBe(httpStatus.BAD_REQUEST);
  });

  it('should respond with status 200 when all parameters are provided', async () => {
    const customer = await createCustomer();
    const token = await generateValidToken(customer);
    const driver = await createDriver({ minKm: 1 });
    const response = await server
      .patch('/ride/confirm')
      .set('Authorization', `Bearer ${token}`)
      .send({
        origin: 'Universidade Federal de Sergipe',
        destination: 'Universidade Tiradentes',
        distance: 10,
        duration: 100,
        driver: {
          id: driver.id,
          name: driver.name,
        },
        value: 1000,
      });

    expect(response.status).toBe(httpStatus.OK);
    expect(response.body).toEqual(
      expect.objectContaining({
        success: true,
      }),
    );
  });

  it('should respond with status 400 when limit query parameter is invalid', async () => {
    const customer = await createCustomer();
    const token = await generateValidToken(customer);
    const driver = await createDriver({ minKm: 1 });

    const response = await server
      .patch('/ride/confirm?limit=0')
      .set('Authorization', `Bearer ${token}`)
      .send({
        origin: 'Origin A',
        destination: 'Destination B',
        distance: 10,
        duration: 100,
        driver: { id: driver.id, name: driver.name },
        value: 1000,
      });

    expect(response.status).toBe(httpStatus.BAD_REQUEST);
  });
});

describe('GET /ride', () => {
  it('should respond with status 401 when token is not provided', async () => {
    const response = await server.get('/ride');

    expect(response.status).toBe(httpStatus.UNAUTHORIZED);
  });

  it('should return at most 10 most recent rides by default', async () => {
    const customer = await createCustomer();
    const token = await generateValidToken(customer);
    const driver = await createDriver({ minKm: 1 });
    const origin = await createOrigin();
    const destination = await createDestination();

    const createdRides = [];
    for (let i = 0; i < 15; i++) {
      const ride = await createRide({
        customerId: customer.id,
        driverId: driver.id,
        originId: origin.id,
        destinationId: destination.id,
      });
      createdRides.push(ride);
    }

    const response = await server.get('/ride').set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(httpStatus.OK);
    expect(response.body.rides).toHaveLength(10);
    // Most recent rides returned first
    expect(response.body.rides[0].id).toBe(createdRides[14].id);
    expect(response.body.rides[9].id).toBe(createdRides[5].id);
  });

  it('should respect custom limit query parameter on GET /ride', async () => {
    const customer = await createCustomer();
    const token = await generateValidToken(customer);
    const driver = await createDriver({ minKm: 1 });
    const origin = await createOrigin();
    const destination = await createDestination();

    for (let i = 0; i < 15; i++) {
      await createRide({
        customerId: customer.id,
        driverId: driver.id,
        originId: origin.id,
        destinationId: destination.id,
      });
    }

    const response4 = await server.get('/ride?limit=4').set('Authorization', `Bearer ${token}`);
    expect(response4.status).toBe(httpStatus.OK);
    expect(response4.body.rides).toHaveLength(4);

    const response12 = await server.get('/ride?limit=12').set('Authorization', `Bearer ${token}`);
    expect(response12.status).toBe(httpStatus.OK);
    expect(response12.body.rides).toHaveLength(12);
  });

  it('should apply default limit of 10 and custom limit when filtering by driver_id', async () => {
    const customer = await createCustomer();
    const token = await generateValidToken(customer);
    const driver1 = await createDriver({ minKm: 1 });
    const driver2 = await createDriver({ minKm: 1 });
    const origin = await createOrigin();
    const destination = await createDestination();

    const driver1Rides = [];
    for (let i = 0; i < 13; i++) {
      const ride = await createRide({
        customerId: customer.id,
        driverId: driver1.id,
        originId: origin.id,
        destinationId: destination.id,
      });
      driver1Rides.push(ride);
    }
    await createRide({
      customerId: customer.id,
      driverId: driver2.id,
      originId: origin.id,
      destinationId: destination.id,
    });

    const defaultRes = await server.get(`/ride?driver_id=${driver1.id}`).set('Authorization', `Bearer ${token}`);
    expect(defaultRes.status).toBe(httpStatus.OK);
    expect(defaultRes.body.rides).toHaveLength(10);
    expect(defaultRes.body.rides[0].id).toBe(driver1Rides[12].id);
    expect(defaultRes.body.rides[9].id).toBe(driver1Rides[3].id);

    const customRes = await server.get(`/ride?driver_id=${driver1.id}&limit=3`).set('Authorization', `Bearer ${token}`);
    expect(customRes.status).toBe(httpStatus.OK);
    expect(customRes.body.rides).toHaveLength(3);
  });

  it.each(['0', '-5', 'abc', '2.5', ''])(
    'should respond with status 400 when limit is invalid ("%s") on GET /ride',
    async (invalidLimit) => {
      const customer = await createCustomer();
      const token = await generateValidToken(customer);

      const response = await server.get(`/ride?limit=${invalidLimit}`).set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(httpStatus.BAD_REQUEST);
    },
  );
});

describe('Global query limit validation across endpoints', () => {
  it('should reject invalid limit on GET /health', async () => {
    const response = await server.get('/health?limit=-1');
    expect(response.status).toBe(httpStatus.BAD_REQUEST);
  });

  it('should reject invalid limit on POST /users', async () => {
    const response = await server.post('/users?limit=0').send({
      name: faker.name.findName(),
      email: faker.internet.email(),
      password: faker.internet.password(6),
    });
    expect(response.status).toBe(httpStatus.BAD_REQUEST);
  });

  it('should reject invalid limit on POST /auth/sign-in', async () => {
    const response = await server.post('/auth/sign-in?limit=abc').send({
      email: faker.internet.email(),
      password: faker.internet.password(6),
    });
    expect(response.status).toBe(httpStatus.BAD_REQUEST);
  });

  it('should reject invalid limit on POST /auth/forgot-password', async () => {
    const response = await server.post('/auth/forgot-password?limit=0').send({
      email: faker.internet.email(),
    });
    expect(response.status).toBe(httpStatus.BAD_REQUEST);
  });

  it('should reject invalid limit on POST /auth/reset-password', async () => {
    const response = await server.post('/auth/reset-password?limit=-2').send({
      token: '1234',
      password: faker.internet.password(6),
    });
    expect(response.status).toBe(httpStatus.BAD_REQUEST);
  });
});
