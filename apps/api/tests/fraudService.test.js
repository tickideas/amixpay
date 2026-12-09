/**
 * Unit tests for fraudService.evaluateTransaction — LARGE_AMOUNT rule.
 * DB, Redis and the exchange-rate source are mocked; no network or database.
 */

jest.mock('../src/db/knex', () => jest.fn());
jest.mock('../src/redis/client', () => ({
  redisIncr: jest.fn().mockResolvedValue(1),
  redisExpire: jest.fn().mockResolvedValue(true),
  redisExists: jest.fn().mockResolvedValue(false),
  redisSet: jest.fn().mockResolvedValue(true),
  redisGet: jest.fn().mockResolvedValue(null),
}));
jest.mock('axios', () => ({ get: jest.fn(() => Promise.reject(new Error('network disabled in tests'))) }));

const currencyService = require('../src/services/currencyService');
const fraudService = require('../src/services/fraudService');

const RATES = { USD: 1, NGN: 1500, KES: 130, EUR: 0.9 };

const evaluate = (amount, currencyCode) =>
  fraudService.evaluateTransaction({ userId: 'user-1', amount, currencyCode });

const rules = (result) => result.flags.map((f) => f.rule);

describe('fraudService — LARGE_AMOUNT uses USD value', () => {
  let getRates;

  beforeEach(() => {
    getRates = jest.spyOn(currencyService, 'getRates').mockResolvedValue(RATES);
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('USD amounts are compared as-is without a rate lookup', async () => {
    const below = await evaluate(9999.99, 'USD');
    expect(rules(below)).not.toContain('LARGE_AMOUNT');

    const above = await evaluate(10000, 'USD');
    expect(rules(above)).toContain('LARGE_AMOUNT');
    expect(above.riskScore).toBe(40);

    expect(getRates).not.toHaveBeenCalled();
  });

  test('non-USD amount below $10,000 equivalent is not flagged', async () => {
    // NGN 1,000,000 ≈ $666.67 — previously flagged because the raw amount was used
    const ngn = await evaluate(1000000, 'NGN');
    expect(rules(ngn)).not.toContain('LARGE_AMOUNT');
    expect(ngn.riskScore).toBe(0);
    expect(ngn.requiresReview).toBe(false);

    // KES 50,000 ≈ $384.62
    const kes = await evaluate('50000', 'KES');
    expect(rules(kes)).not.toContain('LARGE_AMOUNT');
  });

  test('non-USD amount at or above $10,000 equivalent is flagged', async () => {
    // NGN 15,000,000 = $10,000
    const ngn = await evaluate(15000000, 'NGN');
    expect(rules(ngn)).toContain('LARGE_AMOUNT');
    expect(ngn.riskScore).toBe(40);

    // EUR 9,500 ≈ $10,555 — raw amount is below the threshold, USD value is above
    const eur = await evaluate(9500, 'EUR');
    expect(rules(eur)).toContain('LARGE_AMOUNT');
  });

  test('conversion failure flags for review without blocking', async () => {
    jest.spyOn(currencyService, 'convert').mockRejectedValue(new Error('rate lookup failed'));

    const result = await evaluate(1000000, 'NGN');
    expect(rules(result)).toContain('CONVERSION_FAILED');
    expect(rules(result)).not.toContain('LARGE_AMOUNT');
    expect(result.requiresReview).toBe(true);
    expect(result.shouldBlock).toBe(false);
    expect(result.riskScore).toBe(0);
  });

  test('non-numeric conversion result is treated as a failure', async () => {
    jest.spyOn(currencyService, 'convert').mockResolvedValue({ amount: NaN, rate: NaN, fee: 0 });

    const result = await evaluate(500, 'KES');
    expect(rules(result)).toContain('CONVERSION_FAILED');
    expect(result.requiresReview).toBe(true);
    expect(result.shouldBlock).toBe(false);
  });
});
