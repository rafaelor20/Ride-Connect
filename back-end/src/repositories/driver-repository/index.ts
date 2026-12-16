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
  const maxMinKmInt = options?.maxMinKm !== undefined ? Math.floor(options.maxMinKm) : undefined;

  const drivers = await prisma.driver.findMany({
    where: maxMinKmInt !== undefined ? { minKm: { lte: maxMinKmInt } } : undefined,
    orderBy: [{ pricePerKmInCents: 'asc' }, { id: 'asc' }],
    take: limit,
    select: {
      id: true,
      name: true,
      description: true,
      vehicle: true,
      pricePerKmInCents: true,
      minKm: true,
    },
  });

  if (drivers.length === 0) {
    return [];
  }

  const driverIds = drivers.map((driver) => driver.id);
  const reviews = await prisma.$queryRaw<Array<{ driverId: number; rating: number; comment: string }>>`
    SELECT "driverId", rating, comment
    FROM (
      SELECT
        r."driverId" AS "driverId",
        rev.rating AS rating,
        rev.comment AS comment,
        ROW_NUMBER() OVER (PARTITION BY r."driverId" ORDER BY rev.id DESC) AS rn
      FROM "Review" rev
      INNER JOIN "Ride" r ON r.id = rev."rideId"
      WHERE r."driverId" IN (${Prisma.join(driverIds)})
    ) ranked
    WHERE rn <= ${limit}
    ORDER BY "driverId" ASC, rn ASC
  `;

  const reviewsByDriverId = new Map<number, Array<{ rating: number; comment: string }>>();
  for (const review of reviews) {
    const driverId = review.driverId;
    const list = reviewsByDriverId.get(driverId);
    const item = { rating: review.rating, comment: review.comment };
    if (list) {
      list.push(item);
    } else {
      reviewsByDriverId.set(driverId, [item]);
    }
  }

  return drivers.map((driver) => ({
    ...driver,
    reviews: reviewsByDriverId.get(driver.id) || [],
  }));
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
