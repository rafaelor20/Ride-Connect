import Joi from 'joi';

export const DEFAULT_QUERY_LIMIT = 10;

export const queryLimitSchema = Joi.object({
  limit: Joi.number().integer().min(1).optional(),
}).unknown(true);

export function parseQueryLimit(limit: unknown): number {
  if (typeof limit !== 'number' && typeof limit !== 'string') {
    return DEFAULT_QUERY_LIMIT;
  }

  if (typeof limit === 'string' && limit.trim() === '') {
    return DEFAULT_QUERY_LIMIT;
  }

  const parsed = Number(limit);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return DEFAULT_QUERY_LIMIT;
  }

  return parsed;
}
