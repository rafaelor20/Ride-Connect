import { Prisma } from '@prisma/client';
import { prisma } from '@/config';
import { DEFAULT_QUERY_LIMIT } from '@/schemas';
import { conflictError } from '@/errors';

export type LockStrategy = 'pessimistic' | 'optimistic' | 'none';

function isUniqueConstraintError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'P2002');
}

async function findByIdempotencyKey(idempotencyKey: string) {
  return prisma.ride.findUnique({
    where: { idempotencyKey },
    select: {
      id: true,
      customerId: true,
      driverId: true,
    },
  });
}

async function confirmRideTransactionally(data: {
  customerId: number;
  driverId: number;
  originAddress: string;
  destinationAddress: string;
  distanceInKm: number;
  rawDistance: number;
  durationInSec: number;
  valueInCents: number;
  idempotencyKey?: string;
  lockStrategy?: LockStrategy;
}): Promise<{ rideId: number; idempotentReplay: boolean }> {
  const strategy: LockStrategy = data.lockStrategy || (process.env.LOCK_STRATEGY as LockStrategy) || 'pessimistic';

  // Fast-path idempotency check before acquiring any DB lock
  if (data.idempotencyKey) {
    const existing = await findByIdempotencyKey(data.idempotencyKey);
    if (existing) {
      if (existing.customerId !== data.customerId) {
        throw conflictError('Idempotency-Key already used by another customer');
      }
      return { rideId: existing.id, idempotentReplay: true };
    }
  }

  const maxAttempts = strategy === 'optimistic' ? 6 : 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const rideId = await prisma.$transaction(
        async (tx) => {
          if (strategy === 'pessimistic') {
            const lockedDrivers = await tx.$queryRaw<Array<{ id: number; minKm: number; version: number }>>`
              SELECT id, "minKm", version FROM "Driver" WHERE id = ${data.driverId} FOR UPDATE
            `;
            const driver = lockedDrivers[0];
            if (!driver) {
              throw new Error('Invalid driver ID');
            }
            if (driver.minKm > data.rawDistance) {
              throw new Error('Distance is less than the minimum allowed');
            }
            await tx.driver.update({
              where: { id: driver.id },
              data: { version: { increment: 1 } },
            });
          } else if (strategy === 'optimistic') {
            const driver = await tx.driver.findUnique({
              where: { id: data.driverId },
              select: { id: true, minKm: true, version: true },
            });
            if (!driver) {
              throw new Error('Invalid driver ID');
            }
            if (driver.minKm > data.rawDistance) {
              throw new Error('Distance is less than the minimum allowed');
            }
            const updated = await tx.driver.updateMany({
              where: { id: driver.id, version: driver.version },
              data: { version: { increment: 1 } },
            });
            if (updated.count === 0) {
              const err = new Error('OPTIMISTIC_LOCK_CONFLICT');
              err.name = 'OptimisticLockConflict';
              throw err;
            }
          } else {
            const driver = await tx.driver.findUnique({
              where: { id: data.driverId },
              select: { id: true, minKm: true },
            });
            if (!driver) {
              throw new Error('Invalid driver ID');
            }
            if (driver.minKm > data.rawDistance) {
              throw new Error('Distance is less than the minimum allowed');
            }
          }

          const created = await tx.ride.create({
            data: {
              customer: { connect: { id: data.customerId } },
              driver: { connect: { id: data.driverId } },
              origin: { create: { address: data.originAddress } },
              destination: { create: { address: data.destinationAddress } },
              distanceInKm: data.distanceInKm,
              durationInSec: data.durationInSec,
              valueInCents: data.valueInCents,
              ...(data.idempotencyKey ? { idempotencyKey: data.idempotencyKey } : {}),
            },
            select: { id: true },
          });

          return created.id;
        },
        { timeout: 10000 },
      );

      return { rideId, idempotentReplay: false };
    } catch (error) {
      if (data.idempotencyKey && isUniqueConstraintError(error)) {
        const existing = await findByIdempotencyKey(data.idempotencyKey);
        if (existing) {
          if (existing.customerId !== data.customerId) {
            throw conflictError('Idempotency-Key already used by another customer');
          }
          return { rideId: existing.id, idempotentReplay: true };
        }
      }

      if (error instanceof Error && error.name === 'OptimisticLockConflict') {
        if (attempt < maxAttempts) {
          const jitterMs = Math.floor(Math.random() * 15 * attempt) + 5;
          await new Promise((resolve) => setTimeout(resolve, jitterMs));
          continue;
        }
        throw conflictError('Concurrent booking conflict on driver; please retry');
      }

      throw error;
    }
  }

  throw conflictError('Concurrent booking conflict on driver; please retry');
}

async function createRideAtomic(data: {
  customerId: number;
  driverId: number;
  originAddress: string;
  destinationAddress: string;
  distanceInKm: number;
  durationInSec: number;
  valueInCents: number;
}) {
  return prisma.ride.create({
    data: {
      customer: { connect: { id: data.customerId } },
      driver: { connect: { id: data.driverId } },
      origin: { create: { address: data.originAddress } },
      destination: { create: { address: data.destinationAddress } },
      distanceInKm: data.distanceInKm,
      durationInSec: data.durationInSec,
      valueInCents: data.valueInCents,
    },
    select: {
      id: true,
    },
  });
}

async function createRide(data: Prisma.RideUncheckedCreateInput) {
  return prisma.ride.create({
    data: {
      customerId: data.customerId,
      driverId: data.driverId,
      originId: data.originId,
      destinationId: data.destinationId,
      distanceInKm: data.distanceInKm,
      durationInSec: data.durationInSec,
      valueInCents: data.valueInCents,
    },
    include: {
      customer: true,
      driver: true,
      origin: true,
      destination: true,
    },
  });
}

async function findById(id: number) {
  const params: Prisma.RideFindUniqueArgs = {
    where: {
      id,
    },
  };

  return prisma.ride.findUnique(params);
}

export type RideFilterDateOptions = {
  date?: string;
  startDate?: string;
  endDate?: string;
  limit?: number;
  offset?: number;
};

function buildDateFilter(dateOptions?: RideFilterDateOptions): Prisma.DateTimeFilter | undefined {
  if (!dateOptions) return undefined;
  const { date, startDate, endDate } = dateOptions;

  if (date) {
    const start = new Date(`${date}T00:00:00.000Z`);
    const end = new Date(`${date}T23:59:59.999Z`);
    if (!isNaN(start.getTime()) && !isNaN(end.getTime())) {
      return { gte: start, lte: end };
    }
  }

  const dateFilter: Prisma.DateTimeFilter = {};
  if (startDate) {
    const start = new Date(`${startDate}T00:00:00.000Z`);
    if (!isNaN(start.getTime())) {
      dateFilter.gte = start;
    }
  }
  if (endDate) {
    const end = new Date(`${endDate}T23:59:59.999Z`);
    if (!isNaN(end.getTime())) {
      dateFilter.lte = end;
    }
  }

  return Object.keys(dateFilter).length > 0 ? dateFilter : undefined;
}

async function findByCustomerId(customerId: number, dateOptions?: RideFilterDateOptions) {
  const dateFilter = buildDateFilter(dateOptions);
  const limit = dateOptions?.limit ?? DEFAULT_QUERY_LIMIT;
  const where: Prisma.RideWhereInput = {
    customerId,
    ...(dateFilter ? { createdAt: dateFilter } : {}),
  };

  const params: Prisma.RideFindManyArgs = {
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit,
    ...(dateOptions?.offset ? { skip: dateOptions.offset } : {}),
    include: {
      driver: {
        select: {
          name: true, // Include only the driver's name
        },
      },
      origin: {
        select: {
          address: true, // Include only the origin's address
        },
      },
      destination: {
        select: {
          address: true, // Include only the destination's address
        },
      },
    },
  };
  return prisma.ride.findMany(params);
}

async function findByCustomerAndDriverId(customerId: number, driverId: number, dateOptions?: RideFilterDateOptions) {
  const dateFilter = buildDateFilter(dateOptions);
  const limit = dateOptions?.limit ?? DEFAULT_QUERY_LIMIT;
  const where: Prisma.RideWhereInput = {
    customerId,
    driverId,
    ...(dateFilter ? { createdAt: dateFilter } : {}),
  };

  const params: Prisma.RideFindManyArgs = {
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit,
    ...(dateOptions?.offset ? { skip: dateOptions.offset } : {}),
    include: {
      driver: {
        select: {
          name: true, // Include only the driver's name
        },
      },
      origin: {
        select: {
          address: true, // Include only the origin's address
        },
      },
      destination: {
        select: {
          address: true, // Include only the destination's address
        },
      },
    },
  };
  return prisma.ride.findMany(params);
}

const rideRepository = {
  createRide,
  createRideAtomic,
  confirmRideTransactionally,
  findByIdempotencyKey,
  findById,
  findByCustomerId,
  findByCustomerAndDriverId,
};

export default rideRepository;
