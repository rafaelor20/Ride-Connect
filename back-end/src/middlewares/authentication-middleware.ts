import { NextFunction, Request, Response } from 'express';
import httpStatus from 'http-status';
import * as jwt from 'jsonwebtoken';

import { unauthorizedError } from '@/errors';
import { prisma } from '@/config';
import cacheService from '@/services/cache-service';
import { isDatabaseUnavailableError } from '@/utils/resilience';

const SESSION_CACHE_TTL_SEC = 300;

export async function authenticateToken(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = req.header('Authorization');
  if (!authHeader) return generateUnauthorizedResponse(res);

  const token = authHeader.split(' ')[1];
  if (!token) return generateUnauthorizedResponse(res);

  try {
    const { userId } = jwt.verify(token, process.env.JWT_SECRET) as JWTPayload;

    const sessionCacheKey = `session:${cacheService.hashKeyPart(token)}`;
    const cachedCustomerId = await cacheService.cacheGetRaw(sessionCacheKey);

    if (cachedCustomerId === null) {
      const session = await prisma.session.findFirst({
        where: {
          token,
        },
        select: {
          id: true,
          customerId: true,
        },
      });
      if (!session) return generateUnauthorizedResponse(res);

      await cacheService.cacheSetRaw(sessionCacheKey, String(session.customerId), SESSION_CACHE_TTL_SEC);
    }

    req.userId = userId;

    return next();
  } catch (err) {
    if (isDatabaseUnavailableError(err)) {
      res.setHeader('Retry-After', '5');
      return res.status(httpStatus.SERVICE_UNAVAILABLE).send({
        error: 'ServiceUnavailable',
        message: 'Database temporarily unavailable. Please retry shortly.',
      });
    }
    return generateUnauthorizedResponse(res);
  }
}

function generateUnauthorizedResponse(res: Response) {
  res.status(httpStatus.UNAUTHORIZED).send(unauthorizedError());
}

export type AuthenticatedRequest = Request & JWTPayload;

type JWTPayload = {
  userId: number;
};
