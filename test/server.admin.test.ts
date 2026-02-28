import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/server/app.js';
import { loadConfig } from '../src/server/config.js';

describe('admin endpoints', () => {
  afterEach(() => {
    delete process.env.OC_ADMIN_TOKEN;
  });

  it('lists and resolves pending approvals', async () => {
    process.env.OC_ADMIN_TOKEN = 'secret';
    const config = await loadConfig();
    const app = await buildApp({ config });

    const pendingBefore = await app.inject({
      method: 'GET',
      url: '/admin/pending',
      headers: {
        'x-oc-admin-token': 'secret'
      }
    });

    expect(pendingBefore.statusCode).toBe(200);

    const confirm = await app.inject({
      method: 'POST',
      url: '/tools/invoke',
      headers: {
        'content-type': 'application/json',
        'x-oc-principal-id': 'alice'
      },
      payload: {
        tool: 'nodes.run'
      }
    });

    const confirmBody = confirm.json();
    expect(confirm.statusCode).toBe(409);

    const pending = await app.inject({
      method: 'GET',
      url: '/admin/pending',
      headers: {
        'x-oc-admin-token': 'secret'
      }
    });
    expect(pending.json().pending).toHaveLength(1);

    const approved = await app.inject({
      method: 'POST',
      url: '/admin/decide',
      headers: {
        'content-type': 'application/json',
        'x-oc-admin-token': 'secret'
      },
      payload: {
        decision_id: confirmBody.decision_id,
        approve: true,
        ttl_ms: 60_000,
        attempt_budget: 1
      }
    });

    expect(approved.statusCode).toBe(200);
    expect(approved.json().envelope_id).toBeTypeOf('string');
    await app.close();
  });
});
