import type { FastifyRequest } from 'fastify';
import { parsePolicyContext, type PolicyContext } from '../../core/schemas.js';
import type {
  IngressPolicyConfig,
  OpenClosedConfig,
  PluginRouteAllowlistEntry
} from '../../server/config.js';

export interface PluginRouteMatch {
  entry: PluginRouteAllowlistEntry;
  context: PolicyContext;
  envelopeId?: string;
  idempotencyKey?: string;
  policy: IngressPolicyConfig;
}

export const isPluginRoute = (request: FastifyRequest): boolean =>
  (request.url.split('?')[0] ?? request.url).startsWith('/api/channels/');

export const matchPluginRoute = (
  request: FastifyRequest,
  config: OpenClosedConfig
): PluginRouteMatch | undefined => {
  const pluginIdHeader = request.headers['x-oc-plugin-id'];
  const pluginId =
    typeof pluginIdHeader === 'string' ? pluginIdHeader : 'unknown';
  const path = request.url.split('?')[0] ?? request.url;
  const method = request.method.toUpperCase();
  const ingressId = `plugin_http:${pluginId}:${method}:${path}`;

  const entry = config.plugin_route_allowlist.find(
    (candidate) =>
      candidate.plugin_id === pluginId &&
      candidate.method.toUpperCase() === method &&
      candidate.exact_path === path
  );

  if (!entry) {
    return undefined;
  }

  const basePolicy =
    config.policy.defaults.plugin_http_default ??
    config.policy.defaults['http:POST:/tools/invoke'];

  return {
    entry,
    context: parsePolicyContext({
      ingress_id: ingressId,
      plane: 'plugin_http',
      method,
      path,
      principal_id:
        typeof request.headers['x-oc-principal-id'] === 'string'
          ? request.headers['x-oc-principal-id']
          : 'anonymous',
      session_key:
        typeof request.headers['x-oc-session-key'] === 'string'
          ? request.headers['x-oc-session-key']
          : undefined,
      target:
        typeof request.headers['x-oc-target'] === 'string'
          ? request.headers['x-oc-target']
          : undefined,
      sink_tags: [...entry.sink_tags],
      plugin_id: pluginId,
      ip: request.ip,
      timestamp: new Date().toISOString()
    }),
    envelopeId:
      typeof request.headers['x-oc-envelope-id'] === 'string'
        ? request.headers['x-oc-envelope-id']
        : undefined,
    idempotencyKey:
      typeof request.headers['idempotency-key'] === 'string'
        ? request.headers['idempotency-key']
        : undefined,
    policy: {
      ...basePolicy,
      require_envelope: entry.require_envelope
    }
  };
};
