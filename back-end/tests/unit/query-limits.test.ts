import { DEFAULT_QUERY_LIMIT, parseQueryLimit, queryLimitSchema } from '@/schemas';

describe('query-schemas', () => {
  describe('DEFAULT_QUERY_LIMIT', () => {
    it('defaults to 10', () => {
      expect(DEFAULT_QUERY_LIMIT).toBe(10);
    });
  });

  describe('queryLimitSchema', () => {
    it('accepts omitted limit and preserves other query parameters', () => {
      const { error } = queryLimitSchema.validate({ driver_id: '2', date: '2026-12-15' });
      expect(error).toBeUndefined();
    });

    it('accepts positive integer string or number limit', () => {
      expect(queryLimitSchema.validate({ limit: '1' }).error).toBeUndefined();
      expect(queryLimitSchema.validate({ limit: '10' }).error).toBeUndefined();
      expect(queryLimitSchema.validate({ limit: 25 }).error).toBeUndefined();
    });

    it.each(['0', '-1', 'abc', '1.5', '', ['5', '10']])('rejects invalid limit value %p', (limit) => {
      const { error } = queryLimitSchema.validate({ limit });
      expect(error).toBeDefined();
    });
  });

  describe('parseQueryLimit', () => {
    it('returns default 10 for undefined or invalid values', () => {
      expect(parseQueryLimit(undefined)).toBe(10);
      expect(parseQueryLimit(null)).toBe(10);
      expect(parseQueryLimit('')).toBe(10);
      expect(parseQueryLimit('   ')).toBe(10);
      expect(parseQueryLimit('0')).toBe(10);
      expect(parseQueryLimit('-5')).toBe(10);
      expect(parseQueryLimit('2.5')).toBe(10);
      expect(parseQueryLimit('abc')).toBe(10);
      expect(parseQueryLimit(true)).toBe(10);
      expect(parseQueryLimit(['5'])).toBe(10);
    });

    it('parses valid positive integer limits', () => {
      expect(parseQueryLimit('1')).toBe(1);
      expect(parseQueryLimit('15')).toBe(15);
      expect(parseQueryLimit(7)).toBe(7);
    });
  });
});
