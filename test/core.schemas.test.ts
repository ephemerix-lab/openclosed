import { describe, expect, it } from 'vitest';
import {
  computeIntentHash,
  normalizeRequestBody,
  parseAuditRecord,
  parseEnvelope,
  parsePolicyContext,
  sha256
} from '../src/core/schemas.js';

describe('core schemas', () => {
  it('validates policy context and envelope shapes', () => {
    const context = parsePolicyContext({
      ingress_id: 'http:POST:/tools/invoke',
      plane: 'http',
      method: 'POST',
      path: '/tools/invoke',
      principal_id: 'alice',
      sink_tags: ['PROC'],
      timestamp: new Date().toISOString()
    });

    const envelope = parseEnvelope({
      envelope_id: 'env-1',
      principal_id: 'alice',
      allowed_ingress_ids: ['http:POST:/tools/invoke'],
      allowed_sink_tags: ['PROC'],
      expiry_ts: new Date(Date.now() + 1_000).toISOString(),
      attempt_budget: 1
    });

    expect(context.principal_id).toBe('alice');
    expect(envelope.envelope_id).toBe('env-1');
  });

  it('normalizes request bodies deterministically', () => {
    const a = normalizeRequestBody({ b: 1, a: [3, { z: true, y: false }] });
    const b = normalizeRequestBody({ a: [3, { y: false, z: true }], b: 1 });

    expect(a).toBe(b);
    expect(sha256(a)).toHaveLength(64);
    expect(computeIntentHash('http:POST:/tools/invoke', a)).toHaveLength(64);
  });

  it('validates audit records', () => {
    const record = parseAuditRecord({
      timestamp: new Date().toISOString(),
      decision: 'DENY',
      ingress_id: 'http:POST:/tools/invoke',
      principal_id: 'alice',
      sink_tags: ['PROC'],
      result: 'blocked',
      reason_code: 'TEST',
      request_hash: sha256('{}')
    });

    expect(record.reason_code).toBe('TEST');
  });
});
