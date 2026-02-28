import { describe, expect, it } from 'vitest';
import { resolveSinkTags } from '../src/adapters/openclaw/sinkTagRegistry.js';

describe('sink tag registry', () => {
  it('maps known tool names and maximizes unknown tools', () => {
    expect(
      resolveSinkTags('http:POST:/tools/invoke', { tool: 'nodes.run' })
    ).toEqual(['PROC', 'EVAL', 'CONFIG']);

    expect(
      resolveSinkTags('http:POST:/tools/invoke', { tool: 'web_fetch' })
    ).toEqual(['NET']);

    expect(
      resolveSinkTags('http:POST:/tools/invoke', { tool: 'mystery' })
    ).toHaveLength(6);
  });
});
