import { Client } from '@googlemaps/google-maps-services-js';

import userRepository from '../../repositories/user-repository';
import driverRepository from '../../repositories/driver-repository';
import rideRepository from '../../repositories/ride-repository';
import cacheService from '../cache-service';
import { estimateRoute } from './maps-provider';
import { DEFAULT_QUERY_LIMIT } from '@/schemas';
import { isDatabaseUnavailableError } from '@/utils/resilience';

const ROUTE_ESTIMATE_TTL_SEC = 600;
const DRIVERS_CATALOG_TTL_SEC = 120;
const CUSTOMER_RIDES_TTL_SEC = 60;

function ridesVersionKey(customerId: number): string {
  return `rides:ver:${customerId}`;
}

const client = new Client({});

async function checkCustomerExists(customerId: number) {
  try {
    const id = customerId;
    const cacheKey = `customer:exists:${id}`;
    const cached = await cacheService.cacheGetRaw(cacheKey);
    if (cached === '1') {
      return { id };
    }
    const customer = await userRepository.findById(id, { id: true });
    if (!customer) {
      throw new Error('Customer not found');
    }
    await cacheService.cacheSetRaw(cacheKey, '1', 300);
    return customer;
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      throw error;
    }
    throw new Error('Invalid customer ID');
  }
}

async function checkDriverExists(driverId: number) {
  try {
    const id = driverId;
    const driver = await driverRepository.findById(id, { id: true, minKm: true });
    if (!driver) {
      throw new Error('Invalid driver ID');
    }
    return driver;
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      throw error;
    }
    throw new Error('Invalid driver ID');
  }
}

function checkOriginAndDestination(origin: string, destination: string) {
  if (!origin || !destination) {
    throw new Error('Origin and destination are required');
  }

  if (origin == destination) {
    throw new Error('Origin and destination cannot be the same');
  }
}

export async function rideEstimate({ customer_id, origin, destination, limit }: RideEstimateParams) {
  try {
    checkOriginAndDestination(origin, destination);
    await checkCustomerExists(customer_id);

    const resolvedLimit = limit ?? DEFAULT_QUERY_LIMIT;
    const routeCacheKey = `route:estimate:${cacheService.hashKeyPart(
      `${origin.trim().toLowerCase()}|${destination.trim().toLowerCase()}`,
    )}`;

    const { value: routeData } = await cacheService.getOrSetJson(routeCacheKey, ROUTE_ESTIMATE_TTL_SEC, () =>
      estimateRoute(origin, destination, client),
    );
    const { originLocation, destinationLocation, distanceInMeters, durationInSeconds, routeResponse } = routeData;

    const distanceInKm = Number((distanceInMeters / 1000).toFixed(2));
    const maxMinKmInt = Math.floor(distanceInMeters / 1000);
    const driversCacheKey = `drivers:reviews:maxKm:${maxMinKmInt}:limit:${resolvedLimit}`;

    const { value: drivers } = await cacheService.getOrSetJson(driversCacheKey, DRIVERS_CATALOG_TTL_SEC, () =>
      driverRepository.getDriversWithReviews({ maxMinKm: maxMinKmInt, limit: resolvedLimit }),
    );

    const response = {
      origin: {
        latitude: originLocation.lat,
        longitude: originLocation.lng,
      },
      destination: {
        latitude: destinationLocation.lat,
        longitude: destinationLocation.lng,
      },
      distance: distanceInKm,
      duration: Math.round(durationInSeconds),
      options: drivers
        .map((driver) => ({
          id: driver.id,
          name: driver.name,
          description: driver.description,
          vehicle: driver.vehicle,
          review: driver.reviews.slice(0, resolvedLimit),
          // Distance is in meters, price in km * cents, value in km * currency
          value: ((distanceInMeters * driver.pricePerKmInCents) / 100000).toFixed(2),
        }))
        .sort((a, b) => parseFloat(a.value) - parseFloat(b.value)), // Sort by value
      routeResponse,
    };

    return response;
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      throw error;
    }
    if (error.message === 'Invalid customer ID') {
      throw new Error('Invalid customer ID');
    }
    if (error.message === 'Origin and destination are required') {
      throw new Error('Origin and destination are required');
    }
    if (error.message === 'Origin and destination cannot be the same') {
      throw new Error('Origin and destination cannot be the same');
    }
    throw new Error(error.message);
  }
}

export async function rideConfirm({
  customer_id,
  origin,
  destination,
  distance,
  duration,
  driver,
  value,
  idempotencyKey,
}: RideConfirmParams) {
  try {
    checkOriginAndDestination(origin, destination);
    await checkCustomerExists(customer_id);

    const valueInCents = Math.round(value * 100);
    const distanceInKm = Math.round(distance);

    const { rideId, idempotentReplay } = await rideRepository.confirmRideTransactionally({
      customerId: customer_id,
      driverId: driver.id,
      originAddress: origin,
      destinationAddress: destination,
      distanceInKm,
      rawDistance: distance,
      durationInSec: duration,
      valueInCents,
      idempotencyKey,
    });

    if (!idempotentReplay) {
      await cacheService.bumpNamespaceVersion(ridesVersionKey(customer_id));
    }

    return {
      success: true,
      rideId,
      ...(idempotentReplay ? { idempotentReplay: true } : {}),
    };
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      throw error;
    }
    if (error && typeof error === 'object' && (error as { name?: string }).name === 'ConflictError') {
      throw error;
    }
    throw new Error(error instanceof Error ? error.message : String(error));
  }
}

export type RideDateOptions = {
  date?: string;
  startDate?: string;
  endDate?: string;
  limit?: number;
  offset?: number;
};

export async function getRidesByCustomerId(customer_id: string | number, dateOptions?: RideDateOptions) {
  try {
    const customer = await checkCustomerExists(Number(customer_id));
    const rides = await rideRepository.findByCustomerId(customer.id, {
      ...dateOptions,
      limit: dateOptions?.limit ?? DEFAULT_QUERY_LIMIT,
    });
    return rides;
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      throw error;
    }
    throw new Error('Error in getRidesByCustomerId');
  }
}

export async function getRidesByCustomerAndDriverId(
  customer_id: number,
  driver_id: number,
  dateOptions?: RideDateOptions,
) {
  try {
    const [customer, driver] = await Promise.all([checkCustomerExists(customer_id), checkDriverExists(driver_id)]);
    const rides = await rideRepository.findByCustomerAndDriverId(customer.id, driver.id, {
      ...dateOptions,
      limit: dateOptions?.limit ?? DEFAULT_QUERY_LIMIT,
    });

    return rides;
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      throw error;
    }
    throw new Error('Error in getRidesByCustomerAndDriverId');
  }
}

export async function getRidesSerialized(
  customer_id: number,
  driver_id?: number,
  dateOptions?: RideDateOptions,
): Promise<{ json: string; cacheStatus: 'HIT' | 'MISS' | 'BYPASS' | 'COALESCED' }> {
  const normalizedOptions: RideDateOptions = {
    ...dateOptions,
    limit: dateOptions?.limit ?? DEFAULT_QUERY_LIMIT,
  };
  const version = await cacheService.getNamespaceVersion(ridesVersionKey(customer_id));
  const filterSig = cacheService.hashKeyPart(JSON.stringify(normalizedOptions));
  const driverScope = driver_id !== undefined ? `d${driver_id}` : 'all';
  const cacheKey = `rides:c${customer_id}:v${version}:${driverScope}:${filterSig}`;

  const { value, cacheStatus } = await cacheService.getOrSetRaw(cacheKey, CUSTOMER_RIDES_TTL_SEC, async () => {
    const rides =
      driver_id !== undefined
        ? await getRidesByCustomerAndDriverId(customer_id, driver_id, normalizedOptions)
        : await getRidesByCustomerId(customer_id, normalizedOptions);
    return JSON.stringify({ rides });
  });

  return { json: value, cacheStatus };
}

export type RideEstimateParams = { customer_id: number; origin: string; destination: string; limit?: number };
export type RideConfirmParams = {
  customer_id: number;
  origin: string;
  destination: string;
  distance: number;
  duration: number;
  driver: { id: number; name: string };
  value: number;
  idempotencyKey?: string;
};

const rideService = {
  rideEstimate,
  rideConfirm,
  getRidesByCustomerId,
  getRidesByCustomerAndDriverId,
  getRidesSerialized,
};

export default rideService;
