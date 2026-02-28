import { afterEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { OpenClawHttpProxy } from '../src/adapters/openclaw/httpProxy.js';

describe('OpenClawHttpProxy', () => {
  const servers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const close = servers.pop();
      if (close) {
        await close();
      }
    }
  });

  it('proxies allowed requests to the backend', async () => {
    const backend = Fastify();
    backend.post('/tools/invoke', async (request) => ({
      proxied: true,
      header: request.headers['x-openclosed-proxied']
    }));
    await backend.listen({ port: 0, host: '127.0.0.1' });
    servers.push(() => backend.close());
    const address = backend.server.address();
    if (!address || typeof address === 'string') {
      throw new Error('backend address missing');
    }

    const proxy = new OpenClawHttpProxy({
      baseUrl: `http://127.0.0.1:${address.port}`
    });

    const gatewayRequest = {
      body: { tool: 'web_fetch' },
      headers: {
        'content-type': 'application/json'
      },
      method: 'POST',
      raw: {
        url: '/tools/invoke'
      },
      url: '/tools/invoke'
    } as never;

    const result = await proxy.proxy(gatewayRequest);
    expect(result.statusCode).toBe(200);
    expect(result.body.toString()).toContain('"proxied":true');
  });
});
