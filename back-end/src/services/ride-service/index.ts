import { Client } from '@googlemaps/google-maps-services-js';

import userRepository from '../../repositories/user-repository';
import driverRepository from '../../repositories/driver-repository';
import rideRepository from '../../repositories/ride-repository';
import originRepository from '../../repositories/origin-repository';
import destinationRepository from '../../repositories/destination-repository';
import { estimateRoute } from './maps-provider';
import { DEFAULT_QUERY_LIMIT } from '@/schemas';

const client = new Client({});

async function checkCustomerExists(customerId: number) {
  try {
    const id = customerId;
    const customer = await userRepository.findById(id);
    if (!customer) {
      throw new Error('Customer not found');
    }
    return customer;
  } catch (error) {
    throw new Error('Invalid customer ID');
  }
}

async function checkDriverExists(driverId: number) {
  try {
    const id = driverId;
    const driver = await driverRepository.findById(id);
    if (!driver) {
      throw new Error('Invalid driver ID');
    }
    return driver;
  } catch (error) {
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

async function checkDistanceByDriver(driverId: number, distance: number) {
  const driver = await driverRepository.findById(driverId);

  if (!driver) {
    throw new Error('Driver not found');
  }

  if (driver.minKm > distance) {
    throw new Error('Distance is less than the minimum allowed');
  }
}

export async function rideEstimate({ customer_id, origin, destination, limit }: RideEstimateParams) {
  try {
    checkOriginAndDestination(origin, destination);
    await checkCustomerExists(customer_id);

    const resolvedLimit = limit ?? DEFAULT_QUERY_LIMIT;
    const { originLocation, destinationLocation, distanceInMeters, durationInSeconds, routeResponse } =
      await estimateRoute(origin, destination, client);

    const maxMinKm = Math.floor(distanceInMeters / 1000);
    const drivers = await driverRepository.getDriversWithReviews({ maxMinKm, limit: resolvedLimit });
    const distanceInKm = Number((distanceInMeters / 1000).toFixed(2));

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
        .filter((driver) => driver.minKm <= distanceInMeters / 1000) // Filter drivers based on minKm
        .map((driver) => ({
          id: driver.id,
          name: driver.name,
          description: driver.description,
          vehicle: driver.vehicle,
          review: driver.rides
            .flatMap((ride) =>
              Array.isArray(ride.review)
                ? ride.review.map((review) => ({
                    rating: review.rating,
                    comment: review.comment,
                  }))
                : [],
            )
            .slice(0, resolvedLimit),
          // Distance is in meters, price in km * cents, value in km * currency
          value: ((distanceInMeters * driver.pricePerKmInCents) / 100000).toFixed(2),
        }))
        .sort((a, b) => parseFloat(a.value) - parseFloat(b.value)), // Sort by value
      routeResponse,
    };

    return response;
  } catch (error) {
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
}: RideConfirmParams) {
  try {
    checkOriginAndDestination(origin, destination);
    await checkCustomerExists(customer_id);
    await checkDriverExists(driver.id);

    // Check the distance by driver
    await checkDistanceByDriver(driver.id, distance);

    const originAddress = await originRepository.createOrigin({ address: origin });
    const destinationAddress = await destinationRepository.createDestination({
      address: destination,
    });

    value = Math.round(value * 100);
    distance = Math.round(distance);

    await rideRepository.createRide({
      customerId: customer_id,
      driverId: driver.id,
      originId: originAddress.id,
      destinationId: destinationAddress.id,
      distanceInKm: distance,
      durationInSec: duration,
      valueInCents: value,
    });

    const response = { success: true };
    return response;
  } catch (error) {
    throw new Error(error);
  }
}

export type RideDateOptions = {
  date?: string;
  startDate?: string;
  endDate?: string;
  limit?: number;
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
    throw new Error('Error in getRidesByCustomerId');
  }
}

export async function getRidesByCustomerAndDriverId(
  customer_id: number,
  driver_id: number,
  dateOptions?: RideDateOptions,
) {
  try {
    const customer = await checkCustomerExists(customer_id);
    const driver = await checkDriverExists(driver_id);
    const rides = await rideRepository.findByCustomerAndDriverId(customer.id, driver.id, {
      ...dateOptions,
      limit: dateOptions?.limit ?? DEFAULT_QUERY_LIMIT,
    });

    return rides;
  } catch (error) {
    throw new Error('Error in getRidesByCustomerAndDriverId');
  }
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
};

const rideService = {
  rideEstimate,
  rideConfirm,
  getRidesByCustomerId,
  getRidesByCustomerAndDriverId,
};

export default rideService;
