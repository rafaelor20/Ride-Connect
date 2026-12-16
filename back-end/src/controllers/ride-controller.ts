import { Response } from 'express';
import httpStatus from 'http-status';
import { AuthenticatedRequest } from '@/middlewares';
import { parseQueryLimit } from '@/schemas';
import rideService from '@/services/ride-service';
import { isDatabaseUnavailableError } from '@/utils/resilience';

function handleControllerError(res: Response, error: unknown) {
  if (isDatabaseUnavailableError(error)) {
    res.setHeader('Retry-After', '5');
    return res.status(httpStatus.SERVICE_UNAVAILABLE).send({
      error: 'ServiceUnavailable',
      message: 'Database temporarily unavailable. Please retry shortly.',
    });
  }
  if (error && typeof error === 'object' && (error as { name?: string }).name === 'ConflictError') {
    return res.status(httpStatus.CONFLICT).send({ message: (error as Error).message });
  }
  return res.status(httpStatus.BAD_REQUEST).send(error instanceof Error ? error.message : String(error));
}

export async function rideEstimate(req: AuthenticatedRequest, res: Response) {
  try {
    const { origin, destination } = req.body;
    const customer_id = Number(req.userId);
    const limit = parseQueryLimit(req.query.limit);

    const ride = await rideService.rideEstimate({ customer_id, origin, destination, limit });

    return res.status(httpStatus.OK).send(ride);
  } catch (error) {
    return handleControllerError(res, error);
  }
}

export async function rideConfirm(req: AuthenticatedRequest, res: Response) {
  try {
    const { origin, destination, distance, duration, driver, value } = req.body;
    const customer_id = req.userId;
    const rawHeaderKey = req.header('Idempotency-Key') || req.body.idempotencyKey;
    const idempotencyKey =
      typeof rawHeaderKey === 'string' && rawHeaderKey.trim().length > 0
        ? rawHeaderKey.trim().slice(0, 128)
        : undefined;

    const ride = await rideService.rideConfirm({
      customer_id,
      origin,
      destination,
      distance,
      duration,
      driver,
      value,
      idempotencyKey,
    });

    if (ride.idempotentReplay) {
      res.setHeader('X-Idempotency-Replayed', 'true');
    }

    return res.status(httpStatus.OK).send(ride);
  } catch (error) {
    return handleControllerError(res, error);
  }
}

export async function getRidesByCustomerId(req: AuthenticatedRequest, res: Response) {
  try {
    const { driver_id, date, start_date, end_date, limit, offset } = req.query;
    const { userId } = req;

    const parsedOffset = offset !== undefined ? Number(offset) : undefined;

    const queryOptions = {
      date: date ? String(date) : undefined,
      startDate: start_date ? String(start_date) : undefined,
      endDate: end_date ? String(end_date) : undefined,
      limit: parseQueryLimit(limit),
      offset: parsedOffset && Number.isFinite(parsedOffset) && parsedOffset >= 0 ? parsedOffset : undefined,
    };

    const hasDriverId = driver_id !== undefined && driver_id !== '' && driver_id !== null;
    const { json, cacheStatus } = await rideService.getRidesSerialized(
      userId,
      hasDriverId ? Number(driver_id) : undefined,
      queryOptions,
    );

    res.setHeader('X-Cache', cacheStatus);
    return res.status(httpStatus.OK).type('application/json').send(json);
  } catch (error) {
    return handleControllerError(res, error);
  }
}
