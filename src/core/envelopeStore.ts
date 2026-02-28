import { parseEnvelope, type Envelope } from './schemas.js';

export interface ConsumeEnvelopeResult {
  ok: boolean;
  envelope?: Envelope;
  reason?: 'MISSING' | 'REVOKED' | 'BUDGET_EXHAUSTED';
}

export interface EnvelopeStore {
  createEnvelope(envelope: Envelope): Promise<Envelope>;
  getEnvelope(envelopeId: string): Promise<Envelope | undefined>;
  consumeAttempt(envelopeId: string): Promise<ConsumeEnvelopeResult>;
  revokeEnvelope(envelopeId: string): Promise<void>;
  isRevoked(envelopeId: string): Promise<boolean>;
}

export class InMemoryEnvelopeStore implements EnvelopeStore {
  private readonly envelopes = new Map<string, Envelope>();
  private readonly revokedEnvelopeIds = new Set<string>();

  async createEnvelope(envelope: Envelope): Promise<Envelope> {
    const parsed = parseEnvelope(envelope);
    this.envelopes.set(parsed.envelope_id, parsed);
    return parsed;
  }

  async getEnvelope(envelopeId: string): Promise<Envelope | undefined> {
    return this.envelopes.get(envelopeId);
  }

  async consumeAttempt(envelopeId: string): Promise<ConsumeEnvelopeResult> {
    if (this.revokedEnvelopeIds.has(envelopeId)) {
      return { ok: false, reason: 'REVOKED' };
    }

    const envelope = this.envelopes.get(envelopeId);
    if (!envelope) {
      return { ok: false, reason: 'MISSING' };
    }

    if (envelope.attempt_budget <= 0) {
      return { ok: false, reason: 'BUDGET_EXHAUSTED', envelope };
    }

    const nextEnvelope: Envelope = {
      ...envelope,
      attempt_budget: envelope.attempt_budget - 1
    };
    this.envelopes.set(envelopeId, nextEnvelope);

    return { ok: true, envelope: nextEnvelope };
  }

  async revokeEnvelope(envelopeId: string): Promise<void> {
    this.revokedEnvelopeIds.add(envelopeId);
  }

  async isRevoked(envelopeId: string): Promise<boolean> {
    return this.revokedEnvelopeIds.has(envelopeId);
  }
}
