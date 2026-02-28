import { z } from 'zod';

export const geabFailModeSchema = z.enum(['FAIL_CLOSED', 'FAIL_LIMITED']);
export type GeabFailMode = z.infer<typeof geabFailModeSchema>;

export interface GeabPolicy {
  max_attempts: number;
  window_ttl_ms: number;
  cooldown_ttl_ms: number;
  require_idempotency_key: boolean;
  fail_mode: GeabFailMode;
}

export interface GeabResult {
  allowed: boolean;
  remaining?: number;
  retryAfterMs?: number;
  httpStatus?: number;
  reason_code?: string;
}

export interface GeabCounter {
  incrementAndCheck(key: string, policy: GeabPolicy): Promise<GeabResult>;
}

interface CounterState {
  count: number;
  expiresAt: number;
  cooldownUntil?: number;
}

export const buildGeabKey = (input: {
  ingress_id: string;
  principal_id: string;
  idempotency_key?: string;
}): string =>
  [
    encodeURIComponent(input.ingress_id),
    encodeURIComponent(input.principal_id),
    encodeURIComponent(input.idempotency_key ?? '')
  ].join('|');

const parseGeabKey = (
  key: string
): { ingress_id: string; principal_id: string; idempotency_key?: string } => {
  const [ingressId, principalId, idempotencyKey = ''] = key.split('|');
  return {
    ingress_id: decodeURIComponent(ingressId),
    principal_id: decodeURIComponent(principalId),
    idempotency_key: idempotencyKey
      ? decodeURIComponent(idempotencyKey)
      : undefined
  };
};

export class InMemoryGeabCounter implements GeabCounter {
  private readonly counters = new Map<string, CounterState>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  async incrementAndCheck(key: string, policy: GeabPolicy): Promise<GeabResult> {
    try {
      const parsedKey = parseGeabKey(key);
      if (policy.require_idempotency_key && !parsedKey.idempotency_key) {
        return {
          allowed: false,
          httpStatus: 428,
          reason_code: 'IDEMPOTENCY_KEY_REQUIRED'
        };
      }

      const currentTime = this.now();
      const existing = this.counters.get(key);
      if (existing?.cooldownUntil && existing.cooldownUntil > currentTime) {
        return {
          allowed: false,
          httpStatus: 429,
          retryAfterMs: existing.cooldownUntil - currentTime,
          reason_code: 'GEAB_COOLDOWN'
        };
      }

      const state =
        !existing || existing.expiresAt <= currentTime
          ? {
              count: 0,
              expiresAt: currentTime + policy.window_ttl_ms
            }
          : existing;

      state.count += 1;

      if (state.count > policy.max_attempts) {
        state.cooldownUntil = currentTime + policy.cooldown_ttl_ms;
        this.counters.set(key, state);
        return {
          allowed: false,
          httpStatus: 429,
          retryAfterMs: policy.cooldown_ttl_ms,
          reason_code: 'GEAB_LIMIT_EXCEEDED'
        };
      }

      this.counters.set(key, state);
      return {
        allowed: true,
        remaining: policy.max_attempts - state.count
      };
    } catch {
      if (policy.fail_mode === 'FAIL_LIMITED') {
        return {
          allowed: true
        };
      }

      return {
        allowed: false,
        httpStatus: 429,
        reason_code: 'GEAB_FAILURE'
      };
    }
  }
}
