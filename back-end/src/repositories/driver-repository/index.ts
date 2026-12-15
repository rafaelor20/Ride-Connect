import { Prisma } from '@prisma/client';
import { prisma } from '@/config';

async function create(data: Prisma.DriverUncheckedCreateInput) {
  return prisma.driver.create({
    data,
  });
}

async function getDriversWithReviews(maxMinKm?: number) {
  const maxMinKmInt = maxMinKm !== undefined ? Math.floor(maxMinKm) : undefined;
  const drivers = await prisma.driver.findMany({
    where: maxMinKmInt !== undefined ? { minKm: { lte: maxMinKmInt } } : undefined,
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
  const reviews = await prisma.review.findMany({
    where: {
      ride: {
        driverId: { in: driverIds },
      },
    },
    select: {
      rating: true,
      comment: true,
      ride: {
        select: {
          driverId: true,
        },
      },
    },
  });

  const reviewsByDriverId = new Map<number, Array<{ rating: number; comment: string }>>();
  for (const review of reviews) {
    const driverId = review.ride.driverId;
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
