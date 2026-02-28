import { afterEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { InMemoryEnvelopeStore } from '../src/core/envelopeStore.js';
import { computeIntentHash, normalizeRequestBody } from '../src/core/schemas.js';
import { buildApp } from '../src/server/app.js';
import { loadConfig } from '../src/server/config.js';

describe('plugin HTTP governance', () => {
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
  });

  it('denies undeclared plugin routes and allows declared routes with envelopes', async () => {
    backend = Fastify();
    backend.post('/api/channels/ping', async () => ({ ok: true }));
    await backend.listen({ port: 0, host: '127.0.0.1' });
    const address = backend.server.address();
    if (!address || typeof address === 'string') {
      throw new Error('backend address missing');
    }

    process.env.OPENCLAW_BASE_URL = `http://127.0.0.1:${address.port}`;
    const config = await loadConfig();
    const envelopeStore = new InMemoryEnvelopeStore();
    config.plugin_route_allowlist.push({
      plugin_id: 'plug-1',
      method: 'POST',
      exact_path: '/api/channels/ping',
      required_auth_class: 'user',
      sink_tags: ['NET'],
      require_envelope: true
    });
    await envelopeStore.createEnvelope({
      envelope_id: 'plugin-envelope',
      principal_id: 'alice',
      allowed_ingress_ids: ['plugin_http:plug-1:POST:/api/channels/ping'],
      allowed_sink_tags: ['NET'],
      expiry_ts: new Date(Date.now() + 60_000).toISOString(),
      attempt_budget: 1,
      intent_hash: computeIntentHash(
        'plugin_http:plug-1:POST:/api/channels/ping',
        normalizeRequestBody({ action: 'ping' })
      )
    });
    app = await buildApp({ config, envelopeStore });

    const denied = await app.inject({
      method: 'POST',
      url: '/api/channels/blocked',
      headers: {
        'x-oc-plugin-id': 'plug-1'
      }
    });

    expect(denied.statusCode).toBe(403);
    expect(denied.json().reason_code).toBe('PLUGIN_ROUTE_UNDECLARED');

    const first = await app.inject({
      method: 'POST',
      url: '/api/channels/ping',
      headers: {
        'content-type': 'application/json',
        'x-oc-plugin-id': 'plug-1',
        'x-oc-principal-id': 'alice'
      },
      payload: {
        action: 'ping'
      }
    });

    expect(first.statusCode).toBe(403);
    expect(first.json().reason_code).toBe('ENVELOPE_MISSING');

    const allowed = await app.inject({
      method: 'POST',
      url: '/api/channels/ping',
      headers: {
        'content-type': 'application/json',
        'x-oc-plugin-id': 'plug-1',
        'x-oc-principal-id': 'alice',
        'x-oc-envelope-id': 'plugin-envelope'
      },
      payload: {
        action: 'ping'
      }
    });

    expect(allowed.statusCode).toBe(200);
    expect(allowed.json().ok).toBe(true);
  });
});
