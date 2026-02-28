import Fastify, { type FastifyInstance } from 'fastify';
import { FileAuditLog, type AuditLog } from '../logging/auditLog.js';
import { ConfirmQueue, type ConfirmQueueStore } from '../core/confirmQueue.js';
import {
  InMemoryEnvelopeStore,
  type EnvelopeStore
} from '../core/envelopeStore.js';
import { PolicyEngine, type PolicyEngineLike } from '../core/policyEngine.js';
import {
  InMemoryGeabCounter,
  type GeabCounter
} from '../storage/geabCounter.js';
import { OpenClawHttpProxy, type HttpProxyLike } from '../adapters/openclaw/httpProxy.js';
import { registerRoutes } from './routes.js';
import type { OpenClosedConfig } from './config.js';

export interface BuildAppOptions {
  config: OpenClosedConfig;
  auditLog?: AuditLog;
  confirmQueue?: ConfirmQueueStore;
  envelopeStore?: EnvelopeStore;
  geabCounter?: GeabCounter;
  policyEngine?: PolicyEngineLike;
  proxy?: HttpProxyLike;
}

export const buildApp = async ({
  config,
  auditLog,
  confirmQueue,
  envelopeStore,
  geabCounter,
  policyEngine,
  proxy
}: BuildAppOptions): Promise<FastifyInstance> => {
  const app = Fastify();
  const liveEnvelopeStore = envelopeStore ?? new InMemoryEnvelopeStore();
  const liveConfirmQueue = confirmQueue ?? new ConfirmQueue(liveEnvelopeStore);
  const liveGeabCounter = geabCounter ?? new InMemoryGeabCounter();
  const liveAuditLog =
    auditLog ?? new FileAuditLog({ path: config.audit.path });
  const liveProxy =
    proxy ??
    new OpenClawHttpProxy({
      baseUrl: config.server.openclaw_base_url,
      allowNonLoopback: config.server.allow_non_loopback_openclaw
    });
  const livePolicyEngine =
    policyEngine ??
    new PolicyEngine({
      envelopeStore: liveEnvelopeStore,
      confirmQueue: liveConfirmQueue,
      policies: config.policy.defaults
    });

  await registerRoutes(app, {
    auditLog: liveAuditLog,
    confirmQueue: liveConfirmQueue,
    config,
    envelopeStore: liveEnvelopeStore,
    geabCounter: liveGeabCounter,
    policyEngine: livePolicyEngine,
    proxy: liveProxy
  });

  return app;
};
