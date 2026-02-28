import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/server/app.js';
import { loadConfig } from '../src/server/config.js';

describe('failure modes', () => {
  afterEach(() => {
    delete process.env.OC_ADMIN_TOKEN;
  });

  it('fails closed when audit logging fails for sink-tagged requests', async () => {
    process.env.OC_ADMIN_TOKEN = 'secret';
    const config = await loadConfig();
    const app = await buildApp({
      config,
      auditLog: {
        append: async () => {
          throw new Error('disk full');
        },
        readLast: async () => []
      }
    });

    const response = await app.inject({
      method: 'POST',
      url: '/tools/invoke',
      headers: {
        'content-type': 'application/json'
      },
      payload: {
        tool: 'web_fetch'
      }
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().reason_code).toBe('AUDIT_WRITE_FAILED');
    await app.close();
  });
});
