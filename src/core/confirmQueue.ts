import { randomUUID } from 'node:crypto';
import {
  computeIntentHash,
  parsePolicyContext,
  type Envelope,
  type PolicyContext
} from './schemas.js';
import type { EnvelopeStore } from './envelopeStore.js';

export interface PendingDecision {
  decision_id: string;
  context: PolicyContext;
  normalized_body: string;
  reason: string;
  created_at: string;
}

export type ResolvePendingResult =
  | { status: 'approved'; envelope: Envelope }
  | { status: 'denied' }
  | { status: 'not_found' };

export interface ConfirmQueueStore {
  createPending(
    context: PolicyContext,
    normalizedBody: string,
    reason: string
  ): Promise<string>;
  listPending(): Promise<PendingDecision[]>;
  resolvePending(
    decisionId: string,
    approve: boolean,
    ttlMs: number,
    attemptBudget: number
  ): Promise<ResolvePendingResult>;
}

export class ConfirmQueue implements ConfirmQueueStore {
  private readonly pending = new Map<string, PendingDecision>();

  constructor(
    private readonly envelopeStore: EnvelopeStore,
    private readonly now: () => Date = () => new Date()
  ) {}

  async createPending(
    context: PolicyContext,
    normalizedBody: string,
    reason: string
  ): Promise<string> {
    const decisionId = randomUUID();
    this.pending.set(decisionId, {
      decision_id: decisionId,
      context: parsePolicyContext(context),
      normalized_body: normalizedBody,
      reason,
      created_at: this.now().toISOString()
    });
    return decisionId;
  }

  async listPending(): Promise<PendingDecision[]> {
    return [...this.pending.values()];
  }

  async resolvePending(
    decisionId: string,
    approve: boolean,
    ttlMs: number,
    attemptBudget: number
  ): Promise<ResolvePendingResult> {
    const pending = this.pending.get(decisionId);
    if (!pending) {
      return { status: 'not_found' };
    }

    this.pending.delete(decisionId);

    if (!approve) {
      return { status: 'denied' };
    }

    const envelope: Envelope = {
      envelope_id: randomUUID(),
      principal_id: pending.context.principal_id,
      allowed_ingress_ids: [pending.context.ingress_id],
      allowed_sink_tags: [...pending.context.sink_tags],
      expiry_ts: new Date(this.now().getTime() + ttlMs).toISOString(),
      attempt_budget: attemptBudget,
      intent_hash: computeIntentHash(
        pending.context.ingress_id,
        pending.normalized_body
      ),
      target_allowlist: pending.context.target ? [pending.context.target] : undefined
    };

    await this.envelopeStore.createEnvelope(envelope);

    return { status: 'approved', envelope };
  }
}
