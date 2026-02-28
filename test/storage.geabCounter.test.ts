import { describe, expect, it } from 'vitest';
import { buildGeabKey, InMemoryGeabCounter } from '../src/storage/geabCounter.js';

describe('GEAB counter', () => {
  it('tracks monotone attempts within ttl and resets after ttl', async () => {
    let now = 0;
    const counter = new InMemoryGeabCounter(() => now);
    const key = buildGeabKey({
      ingress_id: 'http:POST:/tools/invoke',
      principal_id: 'alice'
    });
    const policy = {
      max_attempts: 2,
      window_ttl_ms: 100,
      cooldown_ttl_ms: 50,
      require_idempotency_key: false,
      fail_mode: 'FAIL_CLOSED' as const
    };

    expect((await counter.incrementAndCheck(key, policy)).remaining).toBe(1);
    expect((await counter.incrementAndCheck(key, policy)).remaining).toBe(0);
    expect((await counter.incrementAndCheck(key, policy)).allowed).toBe(false);

    now = 25;
    expect((await counter.incrementAndCheck(key, policy)).allowed).toBe(false);

    now = 151;
    expect((await counter.incrementAndCheck(key, policy)).allowed).toBe(true);
  });

  it('requires idempotency keys when configured', async () => {
    const counter = new InMemoryGeabCounter();
    const policy = {
      max_attempts: 2,
      window_ttl_ms: 100,
      cooldown_ttl_ms: 50,
      require_idempotency_key: true,
      fail_mode: 'FAIL_CLOSED' as const
    };

    const result = await counter.incrementAndCheck(
      buildGeabKey({
        ingress_id: 'http:POST:/v1/responses',
        principal_id: 'alice'
      }),
      policy
    );

    expect(result.httpStatus).toBe(428);
    expect(result.reason_code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });
});
