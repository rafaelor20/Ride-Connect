import { Prisma } from '@prisma/client';
import { prisma } from '@/config';
import { DEFAULT_QUERY_LIMIT } from '@/schemas';

export type DriverQueryOptions = {
  maxMinKm?: number;
  limit?: number;
};

async function create(data: Prisma.DriverUncheckedCreateInput) {
  return prisma.driver.create({
    data,
  });
}

async function getDriversWithReviews(options?: DriverQueryOptions) {
  const limit = options?.limit ?? DEFAULT_QUERY_LIMIT;
  const where: Prisma.DriverWhereInput = options?.maxMinKm !== undefined ? { minKm: { lte: options.maxMinKm } } : {};

  return prisma.driver.findMany({
    where,
    orderBy: [{ pricePerKmInCents: 'asc' }, { id: 'asc' }],
    take: limit,
    include: {
      rides: {
        where: {
          review: {
            some: {},
          },
        },
        orderBy: { id: 'desc' },
        take: limit,
        include: {
          review: {
            orderBy: { id: 'desc' },
            take: limit,
          },
        },
      },
    },
  });
}

async function findById(id: number, select?: Prisma.DriverSelect) {
  const params: Prisma.DriverFindUniqueArgs = {
    where: {
      id,
    },
  };

  if (select) {
    params.select = select;
  }

  return prisma.driver.findUnique(params);
}

const driverRepository = {
  create,
  findById,
  getDriversWithReviews,
};

export default driverRepository;
