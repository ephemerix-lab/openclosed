import { randomUUID } from 'node:crypto';
import { ConfirmQueueStore } from './confirmQueue.js';
import type { EnvelopeStore } from './envelopeStore.js';
import {
  computeIntentHash,
  parseDecision,
  type Decision,
  type Envelope,
  type PolicyContext,
  type SinkTag
} from './schemas.js';
import { evaluateSessionOwnership } from './sessionOwnershipGuard.js';
import type { IngressPolicyConfig } from '../server/config.js';

const HIGH_RISK_TAGS = new Set<SinkTag>(['PROC', 'CONFIG', 'EVAL', 'SESSION']);

export interface PolicyEngineLike {
  evaluate(
    context: PolicyContext,
    normalizedRequestBody: string,
    envelope?: Envelope
  ): Promise<Decision>;
}

export interface PolicyEngineOptions {
  envelopeStore: EnvelopeStore;
  confirmQueue: ConfirmQueueStore;
  policies: Record<string, IngressPolicyConfig>;
  now?: () => Date;
}

const buildDecision = (
  action: Decision['action'],
  reasonCode: string,
  message: string,
  ttlMs?: number
): Decision =>
  parseDecision({
    action,
    reason_code: reasonCode,
    message,
    decision_id: randomUUID(),
    ttl_ms: ttlMs
  });

export class PolicyEngine implements PolicyEngineLike {
  private readonly now: () => Date;

  constructor(private readonly options: PolicyEngineOptions) {
    this.now = options.now ?? (() => new Date());
  }

  async evaluate(
    context: PolicyContext,
    normalizedRequestBody: string,
    envelope?: Envelope
  ): Promise<Decision> {
    const policy = this.options.policies[context.ingress_id];
    if (!policy) {
      return buildDecision(
        'DENY',
        'UNKNOWN_INGRESS',
        'Ingress is not known to policy'
      );
    }

    if (!envelope) {
      if (policy.require_envelope) {
        return buildDecision(
          'DENY',
          'ENVELOPE_MISSING',
          'A valid envelope is required for this ingress'
        );
      }

      return this.createConfirmDecision(
        context,
        normalizedRequestBody,
        'Envelope approval is required before execution'
      );
    }

    if (await this.options.envelopeStore.isRevoked(envelope.envelope_id)) {
      return buildDecision(
        'DENY',
        'ENVELOPE_REVOKED',
        'Envelope has been revoked'
      );
    }

    if (new Date(envelope.expiry_ts).getTime() <= this.now().getTime()) {
      return buildDecision(
        'DENY',
        'ENVELOPE_EXPIRED',
        'Envelope has expired'
      );
    }

    if (envelope.principal_id !== context.principal_id) {
      return buildDecision(
        'DENY',
        'PRINCIPAL_MISMATCH',
        'Envelope principal does not match the request principal'
      );
    }

    const ingressAllowed =
      envelope.allowed_ingress_ids.includes(context.ingress_id) ||
      (policy.allow_wildcard_ingress &&
        envelope.allowed_ingress_ids.includes('*'));

    if (!ingressAllowed) {
      return buildDecision(
        'DENY',
        'UNKNOWN_INGRESS',
        'Envelope does not authorize this ingress'
      );
    }

    const disallowedSinkTags = context.sink_tags.filter(
      (tag) => !envelope.allowed_sink_tags.includes(tag)
    );
    if (disallowedSinkTags.length > 0) {
      return buildDecision(
        'DENY',
        'SINK_TAGS_NOT_ALLOWED',
        'Envelope does not authorize all requested sink tags'
      );
    }

    if (envelope.intent_hash) {
      const expectedIntentHash = computeIntentHash(
        context.ingress_id,
        normalizedRequestBody
      );
      if (expectedIntentHash !== envelope.intent_hash) {
        return buildDecision(
          'DENY',
          'INTENT_HASH_MISMATCH',
          'Request body does not match the approved intent'
        );
      }
    }

    const sessionOwnership = evaluateSessionOwnership(context, envelope, policy);
    if (!sessionOwnership.allowed) {
      return buildDecision(
        'DENY',
        sessionOwnership.reason_code ?? 'TARGET_NOT_ALLOWED',
        sessionOwnership.message ?? 'Target is not authorized'
      );
    }

    const requiresConfirm = context.sink_tags.some(
      (tag) =>
        HIGH_RISK_TAGS.has(tag) || policy.require_confirm_for_tags.includes(tag)
    );

    if (requiresConfirm && !this.canAutoApprove(context.sink_tags, policy)) {
      return this.createConfirmDecision(
        context,
        normalizedRequestBody,
        'High-risk sink tags require explicit approval'
      );
    }

    const consumeResult = await this.options.envelopeStore.consumeAttempt(
      envelope.envelope_id
    );
    if (!consumeResult.ok) {
      const reasonCode =
        consumeResult.reason === 'BUDGET_EXHAUSTED'
          ? 'ENVELOPE_BUDGET_EXHAUSTED'
          : 'ENVELOPE_MISSING';
      return buildDecision(
        'DENY',
        reasonCode,
        'Envelope cannot be consumed for this request'
      );
    }

    return buildDecision('ALLOW', 'ALLOW', 'Request allowed');
  }

  private canAutoApprove(
    sinkTags: SinkTag[],
    policy: IngressPolicyConfig
  ): boolean {
    return sinkTags.every((tag) => policy.allow_auto_for_tags.includes(tag));
  }

  private async createConfirmDecision(
    context: PolicyContext,
    normalizedRequestBody: string,
    reason: string
  ): Promise<Decision> {
    const decisionId = await this.options.confirmQueue.createPending(
      context,
      normalizedRequestBody,
      reason
    );
    return parseDecision({
      action: 'CONFIRM',
      reason_code: 'CONFIRM_REQUIRED',
      message: reason,
      decision_id: decisionId
    });
  }
}
