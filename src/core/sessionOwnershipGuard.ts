import type { Envelope, PolicyContext } from './schemas.js';
import type { IngressPolicyConfig } from '../server/config.js';

export interface SessionOwnershipResult {
  allowed: boolean;
  reason_code?: string;
  message?: string;
}

export const evaluateSessionOwnership = (
  context: PolicyContext,
  envelope: Envelope | undefined,
  policy: IngressPolicyConfig
): SessionOwnershipResult => {
  if (!context.sink_tags.includes('SESSION') || !context.target) {
    return { allowed: true };
  }

  const targets = envelope?.target_allowlist ?? [];
  if (targets.includes(context.target)) {
    return { allowed: true };
  }

  if (
    policy.allow_wildcard_targets &&
    targets.includes('*')
  ) {
    return { allowed: true };
  }

  return {
    allowed: false,
    reason_code: 'TARGET_NOT_ALLOWED',
    message: 'Session target is not authorized by the envelope'
  };
};
