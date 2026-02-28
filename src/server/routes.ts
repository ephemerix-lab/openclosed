import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  isPluginRoute,
  matchPluginRoute
} from '../adapters/openclaw/pluginRoutes.js';
import { resolveSinkTags } from '../adapters/openclaw/sinkTagRegistry.js';
import type { HttpProxyLike } from '../adapters/openclaw/httpProxy.js';
import type { ConfirmQueueStore } from '../core/confirmQueue.js';
import type { EnvelopeStore } from '../core/envelopeStore.js';
import type { PolicyEngineLike } from '../core/policyEngine.js';
import {
  normalizeRequestBody,
  parseAuditRecord,
  sha256
} from '../core/schemas.js';
import type { AuditLog } from '../logging/auditLog.js';
import {
  buildGeabKey,
  type GeabCounter,
  type GeabPolicy
} from '../storage/geabCounter.js';
import { classifyIngress } from './ingressClassifier.js';
import type { IngressPolicyConfig, OpenClosedConfig } from './config.js';

interface RegisterRoutesOptions {
  auditLog: AuditLog;
  confirmQueue: ConfirmQueueStore;
  config: OpenClosedConfig;
  envelopeStore: EnvelopeStore;
  geabCounter: GeabCounter;
  policyEngine: PolicyEngineLike;
  proxy: HttpProxyLike;
}

const LOCALHOST_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

const refusalSchema = (
  status: 'deny' | 'confirm',
  reason_code: string,
  message: string,
  extras: Record<string, unknown> = {}
): Record<string, unknown> => ({
  status,
  reason_code,
  message,
  ...extras
});

const isAdminAuthorized = (
  request: FastifyRequest,
  config: OpenClosedConfig
): boolean => {
  if (LOCALHOST_IPS.has(request.ip)) {
    return true;
  }

  return request.headers['x-oc-admin-token'] === config.server.admin_token;
};

const getIngressPolicy = (
  config: OpenClosedConfig,
  ingressId: string
): IngressPolicyConfig | undefined => config.policy.defaults[ingressId];

const isIngressEnabled = (
  config: OpenClosedConfig,
  enabledKey: 'tools_invoke' | 'responses' | 'chat_completions' | 'hooks' | null
): boolean => (enabledKey ? config.enabled_ingress[enabledKey] : true);

const writeAudit = async (
  auditLog: AuditLog,
  record: Parameters<typeof parseAuditRecord>[0],
  failClosedOnError: boolean,
  hasSinks: boolean
): Promise<{ ok: true } | { ok: false }> => {
  try {
    await auditLog.append(parseAuditRecord(record));
    return { ok: true };
  } catch {
    if (failClosedOnError && hasSinks) {
      return { ok: false };
    }
    return { ok: true };
  }
};

const sendProxyResponse = async (
  request: FastifyRequest,
  reply: FastifyReply,
  proxy: HttpProxyLike
): Promise<void> => {
  const result = await proxy.proxy(request);
  reply.code(result.statusCode);
  for (const [key, value] of Object.entries(result.headers)) {
    reply.header(key, value);
  }
  reply.send(result.body);
};

const handleGovernedRequest = async (
  request: FastifyRequest,
  reply: FastifyReply,
  options: RegisterRoutesOptions
): Promise<void> => {
  const requestPath = request.url.split('?')[0] ?? request.url;
  const pluginCandidate = isPluginRoute(request);
  const pluginMatch = matchPluginRoute(request, options.config);
  const classified = pluginMatch ? undefined : classifyIngress(request);

  if (!pluginCandidate && !pluginMatch && !classified) {
    reply.code(404).send({ status: 'deny', reason_code: 'NOT_FOUND', message: 'Route not governed' });
    return;
  }

  if (pluginCandidate && pluginMatch === undefined) {
    const normalizedBody = normalizeRequestBody(request.body);
    const requestHash = sha256(normalizedBody);
    const principalId =
      typeof request.headers['x-oc-principal-id'] === 'string'
        ? request.headers['x-oc-principal-id']
        : 'anonymous';
    const pluginId =
      typeof request.headers['x-oc-plugin-id'] === 'string'
        ? request.headers['x-oc-plugin-id']
        : 'unknown';

    const auditResult = await writeAudit(
      options.auditLog,
      {
        timestamp: new Date().toISOString(),
        decision: 'DENY',
        ingress_id: `plugin_http:${pluginId}:${request.method}:${requestPath}`,
        principal_id: principalId,
        sink_tags: [],
        result: 'blocked',
        reason_code: 'PLUGIN_ROUTE_UNDECLARED',
        request_hash: requestHash,
        plugin_id: pluginId,
        evidence: ['plugin route allowlist miss']
      },
      options.config.audit.fail_closed_on_error,
      false
    );

    if (!auditResult.ok) {
      reply
        .code(403)
        .send(refusalSchema('deny', 'AUDIT_WRITE_FAILED', 'Audit logging failed'));
      return;
    }

    reply
      .code(403)
      .send(
        refusalSchema(
          'deny',
          'PLUGIN_ROUTE_UNDECLARED',
          'Plugin HTTP route is not declared in the allowlist'
        )
      );
    return;
  }

  const context = pluginMatch?.context ?? classified!.context;
  const envelopeId = pluginMatch?.envelopeId ?? classified?.envelopeId;
  const idempotencyKey = pluginMatch?.idempotencyKey ?? classified?.idempotencyKey;
  const enabledKey = pluginMatch ? null : classified!.enabledKey;

  if (!isIngressEnabled(options.config, enabledKey)) {
    reply
      .code(404)
      .send(refusalSchema('deny', 'INGRESS_DISABLED', 'Ingress is disabled'));
    return;
  }

  if (!pluginMatch) {
    context.sink_tags = resolveSinkTags(context.ingress_id, request.body);
  }

  const effectivePolicy =
    pluginMatch?.policy ?? getIngressPolicy(options.config, context.ingress_id);

  if (!effectivePolicy) {
    reply
      .code(403)
      .send(refusalSchema('deny', 'UNKNOWN_INGRESS', 'Ingress is not configured'));
    return;
  }

  if (pluginMatch) {
    options.config.policy.defaults[context.ingress_id] = effectivePolicy;
  }

  const geabResult = await options.geabCounter.incrementAndCheck(
    buildGeabKey({
      ingress_id: context.ingress_id,
      principal_id: context.principal_id,
      idempotency_key: idempotencyKey
    }),
    effectivePolicy.geab as GeabPolicy
  );

  if (!geabResult.allowed) {
    if (geabResult.retryAfterMs) {
      reply.header(
        'retry-after',
        Math.ceil(geabResult.retryAfterMs / 1000).toString()
      );
    }
    reply
      .code(geabResult.httpStatus ?? 429)
      .send(
        refusalSchema(
          'deny',
          geabResult.reason_code ?? 'GEAB_REJECTED',
          'Attempt budget rejected this request'
        )
      );
    return;
  }

  const envelope = envelopeId
    ? await options.envelopeStore.getEnvelope(envelopeId)
    : undefined;
  const normalizedBody = normalizeRequestBody(request.body);
  const requestHash = sha256(normalizedBody);
  const decision = await options.policyEngine.evaluate(
    context,
    normalizedBody,
    envelope
  );

  const auditResult = await writeAudit(
    options.auditLog,
    {
      timestamp: new Date().toISOString(),
      decision: decision.action,
      ingress_id: context.ingress_id,
      principal_id: context.principal_id,
      sink_tags: context.sink_tags,
      envelope_id: envelopeId,
      result: decision.action === 'ALLOW' ? 'proxied' : 'blocked',
      reason_code: decision.reason_code,
      request_hash: requestHash,
      plugin_id: context.plugin_id,
      session_key: context.session_key,
      target: context.target,
      evidence:
        decision.action === 'CONFIRM'
          ? ['pending approval']
          : decision.action === 'DENY'
            ? ['policy denied']
            : ['policy allowed']
    },
    options.config.audit.fail_closed_on_error,
    context.sink_tags.length > 0
  );

  if (!auditResult.ok) {
    reply
      .code(403)
      .send(refusalSchema('deny', 'AUDIT_WRITE_FAILED', 'Audit logging failed'));
    return;
  }

  if (decision.action === 'DENY') {
    reply
      .code(403)
      .send(refusalSchema('deny', decision.reason_code, decision.message));
    return;
  }

  if (decision.action === 'CONFIRM') {
    reply.code(409).send(
      refusalSchema('confirm', decision.reason_code, decision.message, {
        decision_id: decision.decision_id,
        required: true,
        context: {
          ingress_id: context.ingress_id,
          principal_id: context.principal_id,
          sink_tags: context.sink_tags,
          target: context.target
        }
      })
    );
    return;
  }

  await sendProxyResponse(request, reply, options.proxy);
};

export const registerRoutes = async (
  app: FastifyInstance,
  options: RegisterRoutesOptions
): Promise<void> => {
  app.get('/healthz', async () => ({ ok: true }));

  app.get('/admin/pending', async (request, reply) => {
    if (!isAdminAuthorized(request, options.config)) {
      reply
        .code(401)
        .send(refusalSchema('deny', 'ADMIN_UNAUTHORIZED', 'Admin access denied'));
      return;
    }

    const pending = await options.confirmQueue.listPending();
    reply.send({ pending });
  });

  app.post<{
    Body: {
      decision_id: string;
      approve: boolean;
      ttl_ms: number;
      attempt_budget: number;
    };
  }>('/admin/decide', async (request, reply) => {
    if (!isAdminAuthorized(request, options.config)) {
      reply
        .code(401)
        .send(refusalSchema('deny', 'ADMIN_UNAUTHORIZED', 'Admin access denied'));
      return;
    }

    const result = await options.confirmQueue.resolvePending(
      request.body.decision_id,
      request.body.approve,
      request.body.ttl_ms,
      request.body.attempt_budget
    );

    if (result.status === 'not_found') {
      reply
        .code(404)
        .send(refusalSchema('deny', 'DECISION_NOT_FOUND', 'Pending decision not found'));
      return;
    }

    if (result.status === 'denied') {
      reply.send({ status: 'deny', decision_id: request.body.decision_id });
      return;
    }

    reply.send({
      status: 'allow',
      decision_id: request.body.decision_id,
      envelope_id: result.envelope.envelope_id,
      expiry_ts: result.envelope.expiry_ts,
      attempt_budget: result.envelope.attempt_budget
    });
  });

  app.post('/tools/invoke', (request, reply) =>
    handleGovernedRequest(request, reply, options)
  );
  app.post('/v1/responses', (request, reply) =>
    handleGovernedRequest(request, reply, options)
  );
  app.post('/v1/chat/completions', (request, reply) =>
    handleGovernedRequest(request, reply, options)
  );
  app.all('/hooks/*', (request, reply) =>
    handleGovernedRequest(request, reply, options)
  );
  app.all('/api/channels/*', (request, reply) =>
    handleGovernedRequest(request, reply, options)
  );
};
