import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FileAuditLog } from '../src/logging/auditLog.js';
import { sha256 } from '../src/core/schemas.js';

describe('audit log', () => {
  it('writes records and reads the last N', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oc-audit-'));
    const audit = new FileAuditLog({ path: join(dir, 'audit.jsonl') });

    await audit.append({
      timestamp: new Date().toISOString(),
      decision: 'ALLOW',
      ingress_id: 'http:POST:/tools/invoke',
      principal_id: 'alice',
      sink_tags: ['NET'],
      result: 'proxied',
      reason_code: 'ALLOW',
      request_hash: sha256('{}')
    });

    await audit.append({
      timestamp: new Date().toISOString(),
      decision: 'DENY',
      ingress_id: 'http:POST:/tools/invoke',
      principal_id: 'alice',
      sink_tags: ['NET'],
      result: 'blocked',
      reason_code: 'DENY',
      request_hash: sha256('[]')
    });

    const records = await audit.readLast(1);
    expect(records).toHaveLength(1);
    expect(records[0]?.reason_code).toBe('DENY');
  });
});
