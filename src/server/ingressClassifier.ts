import type { FastifyRequest } from 'fastify';
import { parsePolicyContext, type PolicyContext } from '../core/schemas.js';

export interface ClassifiedIngress {
  context: PolicyContext;
  enabledKey: 'tools_invoke' | 'responses' | 'chat_completions' | 'hooks' | null;
  envelopeId?: string;
  idempotencyKey?: string;
}

const getRequestPath = (request: FastifyRequest): string =>
  request.url.split('?')[0] ?? request.url;

const summarizeHeaders = (request: FastifyRequest): Record<string, string> => {
  const summary: Record<string, string> = {};
  const interestingHeaders = [
    'content-type',
    'idempotency-key',
    'x-oc-principal-id',
    'x-oc-session-key',
    'x-oc-target',
    'x-oc-envelope-id',
    'x-oc-plugin-id'
  ];

  for (const header of interestingHeaders) {
    const value = request.headers[header];
    if (typeof value === 'string') {
      summary[header] = value;
    }
  }

  return summary;
};

const buildContext = (
  request: FastifyRequest,
  ingressId: string,
  enabledKey: ClassifiedIngress['enabledKey']
): ClassifiedIngress => {
  const principalIdHeader = request.headers['x-oc-principal-id'];
  const sessionKeyHeader = request.headers['x-oc-session-key'];
  const targetHeader = request.headers['x-oc-target'];
  const envelopeHeader = request.headers['x-oc-envelope-id'];
  const idempotencyHeader = request.headers['idempotency-key'];
  const principalId =
    typeof principalIdHeader === 'string' ? principalIdHeader : 'anonymous';

  const context = parsePolicyContext({
    ingress_id: ingressId,
    plane: 'http',
    method: request.method,
    path: getRequestPath(request),
    principal_id: principalId,
    session_key: typeof sessionKeyHeader === 'string' ? sessionKeyHeader : undefined,
    target: typeof targetHeader === 'string' ? targetHeader : undefined,
    sink_tags: [],
    headers_summary: summarizeHeaders(request),
    ip: request.ip,
    timestamp: new Date().toISOString()
  });

  return {
    context,
    enabledKey,
    envelopeId: typeof envelopeHeader === 'string' ? envelopeHeader : undefined,
    idempotencyKey:
      typeof idempotencyHeader === 'string' ? idempotencyHeader : undefined
  };
};

export const classifyIngress = (
  request: FastifyRequest
): ClassifiedIngress | undefined => {
  const requestPath = getRequestPath(request);

  if (request.method === 'POST' && requestPath === '/tools/invoke') {
    return buildContext(request, 'http:POST:/tools/invoke', 'tools_invoke');
  }

  if (request.method === 'POST' && requestPath === '/v1/responses') {
    return buildContext(request, 'http:POST:/v1/responses', 'responses');
  }

  if (request.method === 'POST' && requestPath === '/v1/chat/completions') {
    return buildContext(
      request,
      'http:POST:/v1/chat/completions',
      'chat_completions'
    );
  }

  if (requestPath.startsWith('/hooks/')) {
    return buildContext(request, 'http:ANY:hooks.*', 'hooks');
  }

  return undefined;
};
