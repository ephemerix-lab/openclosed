import { describe, expect, it } from 'vitest';
import { ConfirmQueue } from '../src/core/confirmQueue.js';
import { InMemoryEnvelopeStore } from '../src/core/envelopeStore.js';
import { PolicyEngine } from '../src/core/policyEngine.js';
import {
  computeIntentHash,
  normalizeRequestBody
} from '../src/core/schemas.js';
import type { IngressPolicyConfig } from '../src/server/config.js';

const basePolicy: IngressPolicyConfig = {
  require_envelope: false,
  require_confirm_for_tags: ['PROC', 'CONFIG', 'EVAL', 'SESSION'],
  allow_auto_for_tags: ['NET', 'FS'],
  allow_wildcard_ingress: false,
  allow_wildcard_targets: false,
  geab: {
    max_attempts: 5,
    window_ttl_ms: 60_000,
    cooldown_ttl_ms: 60_000,
    require_idempotency_key: false,
    fail_mode: 'FAIL_CLOSED'
  }
};

describe('PolicyEngine', () => {
  it('fails closed for unknown ingress', async () => {
    const envelopeStore = new InMemoryEnvelopeStore();
    const queue = new ConfirmQueue(envelopeStore);
    const engine = new PolicyEngine({
      envelopeStore,
      confirmQueue: queue,
      policies: {}
    });

    const decision = await engine.evaluate(
      {
        ingress_id: 'http:POST:/tools/invoke',
        plane: 'http',
        method: 'POST',
        path: '/tools/invoke',
        principal_id: 'alice',
        sink_tags: ['PROC'],
        timestamp: new Date().toISOString()
      },
      normalizeRequestBody({})
    );

    expect(decision.reason_code).toBe('UNKNOWN_INGRESS');
  });

  it('queues confirmation when no envelope is present', async () => {
    const envelopeStore = new InMemoryEnvelopeStore();
    const queue = new ConfirmQueue(envelopeStore);
    const engine = new PolicyEngine({
      envelopeStore,
      confirmQueue: queue,
      policies: {
        'http:POST:/tools/invoke': basePolicy
      }
    });

    const decision = await engine.evaluate(
      {
        ingress_id: 'http:POST:/tools/invoke',
        plane: 'http',
        method: 'POST',
        path: '/tools/invoke',
        principal_id: 'alice',
        sink_tags: ['PROC'],
        timestamp: new Date().toISOString()
      },
      normalizeRequestBody({ tool: 'nodes.run' })
    );

    expect(decision.action).toBe('CONFIRM');
    const pending = await queue.listPending();
    expect(pending).toHaveLength(1);
  });

  it('denies expired envelopes and target mismatches', async () => {
    const envelopeStore = new InMemoryEnvelopeStore();
    const queue = new ConfirmQueue(envelopeStore);
    const engine = new PolicyEngine({
      envelopeStore,
      confirmQueue: queue,
      policies: {
        'http:POST:/tools/invoke': basePolicy
      }
    });

    await envelopeStore.createEnvelope({
      envelope_id: 'env-expired',
      principal_id: 'alice',
      allowed_ingress_ids: ['http:POST:/tools/invoke'],
      allowed_sink_tags: ['SESSION'],
      expiry_ts: new Date(Date.now() - 1_000).toISOString(),
      attempt_budget: 1,
      target_allowlist: ['session-a']
    });

    const expired = await engine.evaluate(
      {
        ingress_id: 'http:POST:/tools/invoke',
        plane: 'http',
        method: 'POST',
        path: '/tools/invoke',
        principal_id: 'alice',
        target: 'session-a',
        sink_tags: ['SESSION'],
        timestamp: new Date().toISOString()
      },
      normalizeRequestBody({ tool: 'sessions.send' }),
      (await envelopeStore.getEnvelope('env-expired'))!
    );

    expect(expired.reason_code).toBe('ENVELOPE_EXPIRED');

    await envelopeStore.createEnvelope({
      envelope_id: 'env-target',
      principal_id: 'alice',
      allowed_ingress_ids: ['http:POST:/tools/invoke'],
      allowed_sink_tags: ['SESSION'],
      expiry_ts: new Date(Date.now() + 60_000).toISOString(),
      attempt_budget: 1,
      target_allowlist: ['session-a']
    });

    const denied = await engine.evaluate(
      {
        ingress_id: 'http:POST:/tools/invoke',
        plane: 'http',
        method: 'POST',
        path: '/tools/invoke',
        principal_id: 'alice',
        target: 'session-b',
        sink_tags: ['SESSION'],
        timestamp: new Date().toISOString()
      },
      normalizeRequestBody({ tool: 'sessions.send' }),
      (await envelopeStore.getEnvelope('env-target'))!
    );

    expect(denied.reason_code).toBe('TARGET_NOT_ALLOWED');
  });

  it('allows explicit low-risk envelopes and decrements budget', async () => {
    const envelopeStore = new InMemoryEnvelopeStore();
    const queue = new ConfirmQueue(envelopeStore);
    const engine = new PolicyEngine({
      envelopeStore,
      confirmQueue: queue,
      policies: {
        'http:POST:/tools/invoke': basePolicy
      }
    });

    await envelopeStore.createEnvelope({
      envelope_id: 'env-allow',
      principal_id: 'alice',
      allowed_ingress_ids: ['http:POST:/tools/invoke'],
      allowed_sink_tags: ['NET'],
      expiry_ts: new Date(Date.now() + 60_000).toISOString(),
      attempt_budget: 1,
      intent_hash: computeIntentHash(
        'http:POST:/tools/invoke',
        normalizeRequestBody({ other: true })
      )
    });

    const body = { tool: 'web_fetch' };
    const normalized = normalizeRequestBody(body);
    const envelope = (await envelopeStore.getEnvelope('env-allow'))!;

    await envelopeStore.createEnvelope({
      ...envelope,
      intent_hash:
        'f95ad4d5a636fbbf7e8ba9f4d58bc5be4484a1c09cd39391d375c9ec3d4dd47b'
    });

    const mismatch = await engine.evaluate(
      {
        ingress_id: 'http:POST:/tools/invoke',
        plane: 'http',
        method: 'POST',
        path: '/tools/invoke',
        principal_id: 'alice',
        sink_tags: ['NET'],
        timestamp: new Date().toISOString()
      },
      normalized,
      (await envelopeStore.getEnvelope('env-allow'))!
    );

    expect(mismatch.reason_code).toBe('INTENT_HASH_MISMATCH');

    await envelopeStore.createEnvelope({
      envelope_id: 'env-good',
      principal_id: 'alice',
      allowed_ingress_ids: ['http:POST:/tools/invoke'],
      allowed_sink_tags: ['NET'],
      expiry_ts: new Date(Date.now() + 60_000).toISOString(),
      attempt_budget: 1,
      intent_hash: computeIntentHash(
        'http:POST:/tools/invoke',
        normalizeRequestBody({})
      )
    });

    const decision = await engine.evaluate(
      {
        ingress_id: 'http:POST:/tools/invoke',
        plane: 'http',
        method: 'POST',
        path: '/tools/invoke',
        principal_id: 'alice',
        sink_tags: ['NET'],
        timestamp: new Date().toISOString()
      },
      normalizeRequestBody({}),
      (await envelopeStore.getEnvelope('env-good'))!
    );

    expect(decision.action).toBe('ALLOW');

    const exhausted = await engine.evaluate(
      {
        ingress_id: 'http:POST:/tools/invoke',
        plane: 'http',
        method: 'POST',
        path: '/tools/invoke',
        principal_id: 'alice',
        sink_tags: ['NET'],
        timestamp: new Date().toISOString()
      },
      normalizeRequestBody({}),
      (await envelopeStore.getEnvelope('env-good'))!
    );

    expect(exhausted.reason_code).toBe('ENVELOPE_BUDGET_EXHAUSTED');
  });
});
