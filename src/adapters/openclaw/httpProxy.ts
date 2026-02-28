import type { FastifyRequest } from 'fastify';
import { URL } from 'node:url';

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'proxy-connection',
  'content-length',
  'host'
]);

export interface ProxyResult {
  statusCode: number;
  headers: Record<string, string>;
  body: Buffer;
}

export interface HttpProxyLike {
  proxy(request: FastifyRequest): Promise<ProxyResult>;
}

export interface OpenClawHttpProxyOptions {
  baseUrl: string;
  allowNonLoopback?: boolean;
  fetchImpl?: typeof fetch;
  warn?: (message: string) => void;
}

const isLoopbackUrl = (value: string): boolean => {
  const url = new URL(value);
  return ['127.0.0.1', '::1', 'localhost'].includes(url.hostname);
};

export class OpenClawHttpProxy implements HttpProxyLike {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: OpenClawHttpProxyOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;

    if (!options.allowNonLoopback && !isLoopbackUrl(options.baseUrl)) {
      (options.warn ?? console.warn)(
        `OpenClaw backend URL is non-loopback: ${options.baseUrl}`
      );
    }
  }

  async proxy(request: FastifyRequest): Promise<ProxyResult> {
    const upstreamUrl = new URL(
      request.raw.url ?? request.url,
      this.options.baseUrl
    );
    const headers = new Headers();

    for (const [key, value] of Object.entries(request.headers)) {
      if (HOP_BY_HOP_HEADERS.has(key.toLowerCase()) || value === undefined) {
        continue;
      }

      if (Array.isArray(value)) {
        for (const entry of value) {
          headers.append(key, entry);
        }
      } else {
        headers.set(key, String(value));
      }
    }

    headers.set('x-openclosed-proxied', '1');

    const body = this.serializeBody(request.body);
    const response = await this.fetchImpl(upstreamUrl, {
      method: request.method,
      headers,
      body
    });

    const responseHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      if (!HOP_BY_HOP_HEADERS.has(key.toLowerCase()) && key !== 'content-length') {
        responseHeaders[key] = value;
      }
    });

    const buffer = Buffer.from(await response.arrayBuffer());
    return {
      statusCode: response.status,
      headers: responseHeaders,
      body: buffer
    };
  }

  private serializeBody(body: unknown): string | Buffer | undefined {
    if (body === undefined || body === null) {
      return undefined;
    }

    if (Buffer.isBuffer(body)) {
      return body;
    }

    if (typeof body === 'string') {
      return body;
    }

    return JSON.stringify(body);
  }
}
