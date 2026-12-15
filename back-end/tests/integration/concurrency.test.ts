jest.mock('@googlemaps/google-maps-services-js', () => ({
  __esModule: true,
  Client: jest.fn().mockImplementation(() => ({
    geocode: jest.fn(),
    distancematrix: jest.fn(),
  })),
}));

import http from 'http';
import httpStatus from 'http-status';
import supertest from 'supertest';
import { cleanDb, generateValidToken } from '../helpers';
import { createCustomer, createDriver } from '../factories';
import app, { init, close } from '@/app';
import { prisma } from '@/config';

let httpServer: http.Server;
let server: supertest.SuperTest<supertest.Test>;

beforeAll(async () => {
  await init();
  httpServer = app.listen(0);
  server = supertest(httpServer);
});

beforeEach(async () => {
  await cleanDb();
});

afterAll(async () => {
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  await close();
}, 15000);

describe('Stage 5 — Concurrency, Idempotency & Transactional Integrity', () => {
  it('creates exactly ONE ride when 15 simultaneous PATCH /ride/confirm requests share the same Idempotency-Key', async () => {
    const customer = await createCustomer();
    const token = await generateValidToken(customer);
    const driver = await createDriver({ minKm: 1 });
    const idempotencyKey = `idem-burst-${Date.now()}`;

    const payload = {
      origin: 'Av. Paulista, 1000, São Paulo',
      destination: 'Parque Ibirapuera, São Paulo',
      distance: 10,
      duration: 600,
      driver: { id: driver.id, name: driver.name },
      value: 25,
    };

    const responses = await Promise.all(
      Array.from({ length: 15 }, () =>
        server
          .patch('/ride/confirm')
          .set('Authorization', `Bearer ${token}`)
          .set('Idempotency-Key', idempotencyKey)
          .send(payload),
      ),
    );

    const statusCodes = responses.map((r) => r.status);
    expect(statusCodes.every((s) => s === httpStatus.OK)).toBe(true);

    const rideIds = new Set(responses.map((r) => r.body.rideId));
    expect(rideIds.size).toBe(1);

    const replayedCount = responses.filter((r) => r.headers['x-idempotency-replayed'] === 'true').length;
    expect(replayedCount).toBe(14);

    const ridesInDb = await prisma.ride.count({ where: { customerId: customer.id } });
    expect(ridesInDb).toBe(1);

    const updatedDriver = await prisma.driver.findUnique({ where: { id: driver.id } });
    expect(updatedDriver?.version).toBe(1);
  });

  it('rejects with 409 Conflict when a different customer attempts to reuse another customer Idempotency-Key', async () => {
    const customerA = await createCustomer();
    const tokenA = await generateValidToken(customerA);
    const customerB = await createCustomer();
    const tokenB = await generateValidToken(customerB);
    const driver = await createDriver({ minKm: 1 });
    const sharedKey = `idem-shared-${Date.now()}`;

    const payload = {
      origin: 'Origem A',
      destination: 'Destino B',
      distance: 10,
      duration: 600,
      driver: { id: driver.id, name: driver.name },
      value: 20,
    };

    const resA = await server
      .patch('/ride/confirm')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('Idempotency-Key', sharedKey)
      .send(payload);
    expect(resA.status).toBe(httpStatus.OK);

    const resB = await server
      .patch('/ride/confirm')
      .set('Authorization', `Bearer ${tokenB}`)
      .set('Idempotency-Key', sharedKey)
      .send(payload);
    expect(resB.status).toBe(httpStatus.CONFLICT);

    const totalRides = await prisma.ride.count();
    expect(totalRides).toBe(1);
  });

  it('serializes 20 simultaneous distinct bookings for the same driver with zero lost updates on Driver.version', async () => {
    const customer = await createCustomer();
    const token = await generateValidToken(customer);
    const driver = await createDriver({ minKm: 1 });

    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        server
          .patch('/ride/confirm')
          .set('Authorization', `Bearer ${token}`)
          .set('Idempotency-Key', `idem-distinct-${Date.now()}-${i}`)
          .send({
            origin: `Origin ${i}`,
            destination: `Destination ${i}`,
            distance: 10,
            duration: 600,
            driver: { id: driver.id, name: driver.name },
            value: 20,
          }),
      ),
    );

    expect(responses.every((r) => r.status === httpStatus.OK)).toBe(true);
    expect(await prisma.ride.count({ where: { driverId: driver.id } })).toBe(20);

    const updatedDriver = await prisma.driver.findUnique({ where: { id: driver.id } });
    expect(updatedDriver?.version).toBe(20);
  });

  it('handles 10 simultaneous POST /users registrations with the same email atomically (1 x 201, 9 x 409)', async () => {
    const email = `race-${Date.now()}@example.com`;

    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        server.post('/users').send({
          name: 'Race User',
          email,
          password: 'Password123!',
        }),
      ),
    );

    const created = responses.filter((r) => r.status === httpStatus.CREATED).length;
    const conflicts = responses.filter((r) => r.status === httpStatus.CONFLICT).length;

    expect(created).toBe(1);
    expect(conflicts).toBe(9);
    expect(await prisma.customer.count({ where: { email } })).toBe(1);
  });
});
