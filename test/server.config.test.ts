import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/server/config.js';

describe('config loader', () => {
  afterEach(() => {
    delete process.env.OC_BIND_PORT;
    delete process.env.OPENCLAW_BASE_URL;
    delete process.env.OC_ADMIN_TOKEN;
  });

  it('parses yaml and applies env overrides', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oc-config-'));
    const path = join(dir, 'config.yaml');
    await writeFile(
      path,
      `server:
  bind_host: 127.0.0.1
  bind_port: 8787
  openclaw_base_url: http://127.0.0.1:3000
  allow_non_loopback_openclaw: false
  admin_token: token
enabled_ingress:
  tools_invoke: true
  responses: false
  chat_completions: false
  hooks: false
policy:
  defaults:
    http:POST:/tools/invoke:
      require_envelope: false
      require_confirm_for_tags: [PROC]
      allow_auto_for_tags: [NET]
      allow_wildcard_ingress: false
      allow_wildcard_targets: false
      geab:
        max_attempts: 1
        window_ttl_ms: 1000
        cooldown_ttl_ms: 1000
        require_idempotency_key: false
        fail_mode: FAIL_CLOSED
plugin_route_allowlist: []
audit:
  path: ./data/audit.jsonl
  fail_closed_on_error: true
`,
      'utf8'
    );

    process.env.OC_BIND_PORT = '9999';
    process.env.OPENCLAW_BASE_URL = 'http://127.0.0.1:9998';
    process.env.OC_ADMIN_TOKEN = 'override';

    const config = await loadConfig(path);
    expect(config.server.bind_port).toBe(9999);
    expect(config.server.openclaw_base_url).toBe('http://127.0.0.1:9998');
    expect(config.server.admin_token).toBe('override');
  });
});
