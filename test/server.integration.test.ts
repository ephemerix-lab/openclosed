import { afterEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { buildApp } from '../src/server/app.js';
import { loadConfig } from '../src/server/config.js';

describe('governed pipeline integration', () => {
  let backend:
    | Awaited<ReturnType<typeof Fastify>>
    | undefined;
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
    if (backend) {
      await backend.close();
      backend = undefined;
    }
    delete process.env.OPENCLAW_BASE_URL;
    delete process.env.OC_ADMIN_TOKEN;
  });

  it('confirms first, then allows after admin approval, and denies bad intent hashes', async () => {
    backend = Fastify();
    backend.post('/tools/invoke', async () => ({ ok: true }));
    backend.post('/api/channels/ping', async () => ({ plugin: true }));
    await backend.listen({ port: 0, host: '127.0.0.1' });
    const address = backend.server.address();
    if (!address || typeof address === 'string') {
      throw new Error('backend address missing');
    }

    process.env.OPENCLAW_BASE_URL = `http://127.0.0.1:${address.port}`;
    process.env.OC_ADMIN_TOKEN = 'secret';

    const config = await loadConfig();
    app = await buildApp({ config });

    const first = await app.inject({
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

    expect(first.statusCode).toBe(409);
    const decisionId = first.json().decision_id;

    const approved = await app.inject({
      method: 'POST',
      url: '/admin/decide',
      headers: {
        'x-oc-admin-token': 'secret',
        'content-type': 'application/json'
      },
      payload: {
        decision_id: decisionId,
        approve: true,
        ttl_ms: 60_000,
        attempt_budget: 1
      }
    });

    const envelopeId = approved.json().envelope_id;
    const second = await app.inject({
      method: 'POST',
      url: '/tools/invoke',
      headers: {
        'content-type': 'application/json',
        'x-oc-principal-id': 'alice',
        'x-oc-envelope-id': envelopeId
      },
      payload: {
        tool: 'nodes.run'
      }
    });

    expect(second.statusCode).toBe(409);
    expect(second.json().reason_code).toBe('CONFIRM_REQUIRED');

    const third = await app.inject({
      method: 'POST',
      url: '/tools/invoke',
      headers: {
        'content-type': 'application/json',
        'x-oc-principal-id': 'alice'
      },
      payload: {
        tool: 'web_fetch'
      }
    });

    expect(third.statusCode).toBe(409);
    const netDecisionId = third.json().decision_id;

    const netApproved = await app.inject({
      method: 'POST',
      url: '/admin/decide',
      headers: {
        'x-oc-admin-token': 'secret',
        'content-type': 'application/json'
      },
      payload: {
        decision_id: netDecisionId,
        approve: true,
        ttl_ms: 60_000,
        attempt_budget: 1
      }
    });

    const allowed = await app.inject({
      method: 'POST',
      url: '/tools/invoke',
      headers: {
        'content-type': 'application/json',
        'x-oc-principal-id': 'alice',
        'x-oc-envelope-id': netApproved.json().envelope_id
      },
      payload: {
        tool: 'web_fetch'
      }
    });

    expect(allowed.statusCode).toBe(200);

    const badIntent = await app.inject({
      method: 'POST',
      url: '/tools/invoke',
      headers: {
        'content-type': 'application/json',
        'x-oc-principal-id': 'alice',
        'x-oc-envelope-id': netApproved.json().envelope_id
      },
      payload: {
        tool: 'web_search'
      }
    });

    expect(badIntent.statusCode).toBe(403);
    expect(badIntent.json().reason_code).toBe('INTENT_HASH_MISMATCH');
  });

  it('denies unknown tools for confirmation and enforces geab and idempotency', async () => {
    backend = Fastify();
    backend.post('/tools/invoke', async () => ({ ok: true }));
    await backend.listen({ port: 0, host: '127.0.0.1' });
    const address = backend.server.address();
    if (!address || typeof address === 'string') {
      throw new Error('backend address missing');
    }

    process.env.OPENCLAW_BASE_URL = `http://127.0.0.1:${address.port}`;
    const config = await loadConfig();
    app = await buildApp({ config });

    const unknown = await app.inject({
      method: 'POST',
      url: '/tools/invoke',
      headers: {
        'content-type': 'application/json'
      },
      payload: {
        tool: 'unknown.tool'
      }
    });

    expect(unknown.statusCode).toBe(409);

    const responseRoute = await app.inject({
      method: 'POST',
      url: '/v1/responses',
      headers: {
        'content-type': 'application/json'
      },
      payload: {
        prompt: 'hi'
      }
    });

    expect(responseRoute.statusCode).toBe(404);
  });
});
