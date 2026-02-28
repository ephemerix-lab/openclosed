import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import YAML from 'yaml';
import {
  sinkTagSchema,
  type SinkTag
} from '../core/schemas.js';
import {
  geabFailModeSchema,
  type GeabPolicy,
  type GeabFailMode
} from '../storage/geabCounter.js';

export interface IngressPolicyConfig {
  require_envelope: boolean;
  require_confirm_for_tags: SinkTag[];
  allow_auto_for_tags: SinkTag[];
  allow_wildcard_ingress: boolean;
  allow_wildcard_targets: boolean;
  geab: GeabPolicy;
}

export interface PluginRouteAllowlistEntry {
  plugin_id: string;
  method: string;
  exact_path: string;
  required_auth_class: string;
  sink_tags: SinkTag[];
  require_envelope: boolean;
}

export interface OpenClosedConfig {
  server: {
    bind_host: string;
    bind_port: number;
    openclaw_base_url: string;
    allow_non_loopback_openclaw: boolean;
    admin_token: string;
  };
  enabled_ingress: {
    tools_invoke: boolean;
    responses: boolean;
    chat_completions: boolean;
    hooks: boolean;
  };
  policy: {
    defaults: Record<string, IngressPolicyConfig>;
  };
  plugin_route_allowlist: PluginRouteAllowlistEntry[];
  audit: {
    path: string;
    fail_closed_on_error: boolean;
  };
}

const DEFAULT_CONFIG_PATH = 'config/secure_default.yaml';

const geabPolicySchema = z.object({
  max_attempts: z.number().int().positive(),
  window_ttl_ms: z.number().int().positive(),
  cooldown_ttl_ms: z.number().int().nonnegative(),
  require_idempotency_key: z.boolean(),
  fail_mode: geabFailModeSchema
});

const ingressPolicySchema = z.object({
  require_envelope: z.boolean(),
  require_confirm_for_tags: z.array(sinkTagSchema),
  allow_auto_for_tags: z.array(sinkTagSchema),
  allow_wildcard_ingress: z.boolean().default(false),
  allow_wildcard_targets: z.boolean().default(false),
  geab: geabPolicySchema
});

const configSchema = z.object({
  server: z.object({
    bind_host: z.string().default('127.0.0.1'),
    bind_port: z.number().int().positive().default(8787),
    openclaw_base_url: z.string().url().default('http://127.0.0.1:3000'),
    allow_non_loopback_openclaw: z.boolean().default(false),
    admin_token: z.string().min(1)
  }),
  enabled_ingress: z.object({
    tools_invoke: z.boolean(),
    responses: z.boolean(),
    chat_completions: z.boolean(),
    hooks: z.boolean()
  }),
  policy: z.object({
    defaults: z.record(ingressPolicySchema)
  }),
  plugin_route_allowlist: z.array(
    z.object({
      plugin_id: z.string().min(1),
      method: z.string().min(1),
      exact_path: z.string().min(1),
      required_auth_class: z.string().min(1),
      sink_tags: z.array(sinkTagSchema),
      require_envelope: z.boolean()
    })
  ),
  audit: z.object({
    path: z.string().min(1),
    fail_closed_on_error: z.boolean()
  })
});

const applyEnvOverrides = (
  input: OpenClosedConfig
): OpenClosedConfig => ({
  ...input,
  server: {
    ...input.server,
    bind_host: process.env.OC_BIND_HOST ?? input.server.bind_host,
    bind_port: process.env.OC_BIND_PORT
      ? Number(process.env.OC_BIND_PORT)
      : input.server.bind_port,
    openclaw_base_url:
      process.env.OPENCLAW_BASE_URL ?? input.server.openclaw_base_url,
    admin_token: process.env.OC_ADMIN_TOKEN ?? input.server.admin_token
  },
  audit: {
    ...input.audit,
    path: process.env.OC_AUDIT_PATH ?? input.audit.path
  }
});

export const loadConfig = async (
  configPath = process.env.OC_CONFIG_PATH ?? DEFAULT_CONFIG_PATH
): Promise<OpenClosedConfig> => {
  const raw = await readFile(configPath, 'utf8');
  const parsed = configSchema.parse(YAML.parse(raw));
  return applyEnvOverrides(parsed);
};
