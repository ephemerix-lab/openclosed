import { createHash } from 'node:crypto';
import { z } from 'zod';

export const sinkTagValues = [
  'SESSION',
  'NET',
  'FS',
  'PROC',
  'EVAL',
  'CONFIG'
] as const;

export const sinkTagSchema = z.enum(sinkTagValues);
export type SinkTag = z.infer<typeof sinkTagSchema>;

export const ingressIdSchema = z
  .string()
  .regex(
    /^(?:http:(?:[A-Z]+|ANY):(?:\/[^\s]+|hooks\.\*)|plugin_http:[^:\s]+:[A-Z]+:\/[^\s]*)$/,
    'Invalid ingress ID'
  );

export const planeSchema = z.enum(['http', 'plugin_http', 'cli']);

export const policyContextSchema = z.object({
  ingress_id: ingressIdSchema,
  plane: planeSchema,
  method: z.string().min(1),
  path: z.string().min(1),
  principal_id: z.string().min(1),
  session_key: z.string().min(1).optional(),
  target: z.string().min(1).optional(),
  sink_tags: z.array(sinkTagSchema),
  plugin_id: z.string().min(1).optional(),
  headers_summary: z.record(z.string()).optional(),
  ip: z.string().min(1).optional(),
  timestamp: z.string().datetime()
});

const jsonLikeSchema: z.ZodType<unknown> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonLikeSchema),
    z.record(jsonLikeSchema)
  ])
);

export const envelopeSchema = z.object({
  envelope_id: z.string().min(1),
  principal_id: z.string().min(1),
  allowed_ingress_ids: z.array(z.string().min(1)).min(1),
  allowed_sink_tags: z.array(sinkTagSchema),
  expiry_ts: z.string().datetime(),
  attempt_budget: z.number().int().nonnegative(),
  intent_hash: z.string().length(64).optional(),
  target_allowlist: z.array(z.string().min(1)).optional(),
  argument_constraints: z.record(jsonLikeSchema).optional()
});

export const decisionActionSchema = z.enum(['ALLOW', 'DENY', 'CONFIRM']);
export type DecisionAction = z.infer<typeof decisionActionSchema>;

export const decisionSchema = z.object({
  action: decisionActionSchema,
  reason_code: z.string().min(1),
  message: z.string().min(1),
  decision_id: z.string().min(1),
  ttl_ms: z.number().int().positive().optional()
});

export const auditRecordSchema = z.object({
  timestamp: z.string().datetime(),
  decision: decisionActionSchema,
  ingress_id: ingressIdSchema,
  principal_id: z.string().min(1),
  sink_tags: z.array(sinkTagSchema),
  envelope_id: z.string().min(1).optional(),
  result: z.string().min(1),
  reason_code: z.string().min(1),
  request_hash: z.string().length(64),
  response_hash: z.string().length(64).optional(),
  plugin_id: z.string().min(1).optional(),
  session_key: z.string().min(1).optional(),
  target: z.string().min(1).optional(),
  evidence: z.array(z.string()).optional()
});

export type PolicyContext = z.infer<typeof policyContextSchema>;
export type Envelope = z.infer<typeof envelopeSchema>;
export type Decision = z.infer<typeof decisionSchema>;
export type AuditRecord = z.infer<typeof auditRecordSchema>;

export const parsePolicyContext = (input: unknown): PolicyContext =>
  policyContextSchema.parse(input);

export const parseEnvelope = (input: unknown): Envelope =>
  envelopeSchema.parse(input);

export const parseDecision = (input: unknown): Decision =>
  decisionSchema.parse(input);

export const parseAuditRecord = (input: unknown): AuditRecord =>
  auditRecordSchema.parse(input);

const stableSerialize = (
  value: unknown,
  seen: WeakSet<object>
): string => {
  if (value === undefined) {
    return '';
  }

  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableSerialize(entry, seen)).join(',')}]`;
  }

  if (typeof value === 'object') {
    if (seen.has(value)) {
      throw new Error('Cannot normalize circular structures');
    }
    seen.add(value);
    const objectValue = value as Record<string, unknown>;
    const keys = Object.keys(objectValue).sort();
    const body = keys
      .map((key) => `${JSON.stringify(key)}:${stableSerialize(objectValue[key], seen)}`)
      .join(',');
    seen.delete(value);
    return `{${body}}`;
  }

  throw new Error(`Unsupported value type: ${typeof value}`);
};

export const normalizeRequestBody = (value: unknown): string =>
  stableSerialize(value, new WeakSet<object>());

export const sha256 = (input: string): string =>
  createHash('sha256').update(input).digest('hex');

export const computeIntentHash = (
  ingressId: string,
  normalizedRequestBody: string
): string => sha256(`${ingressId}\n${normalizedRequestBody}`);
