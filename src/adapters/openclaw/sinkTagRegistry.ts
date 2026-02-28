import { sinkTagValues, type SinkTag } from '../../core/schemas.js';

const MAX_TAGS = [...sinkTagValues];

const TOOL_SINK_TAGS: Record<string, SinkTag[]> = {
  'nodes.run': ['PROC', 'EVAL', 'CONFIG'],
  'cron.create': ['CONFIG'],
  'sessions.spawn': ['SESSION'],
  'node.event': ['SESSION'],
  'sessions.send': ['SESSION'],
  web_fetch: ['NET'],
  web_search: ['NET'],
  'fs.write': ['FS'],
  file_write: ['FS']
};

const extractToolName = (body: unknown): string | undefined => {
  if (!body || typeof body !== 'object') {
    return undefined;
  }

  const payload = body as Record<string, unknown>;
  const candidates = [
    payload.tool,
    payload.tool_name,
    payload.name,
    payload?.tool && typeof payload.tool === 'object'
      ? (payload.tool as Record<string, unknown>).name
      : undefined,
    payload?.input && typeof payload.input === 'object'
      ? (payload.input as Record<string, unknown>).tool
      : undefined
  ];

  return candidates.find((candidate): candidate is string => typeof candidate === 'string');
};

export const resolveSinkTags = (
  ingressId: string,
  body: unknown
): SinkTag[] => {
  if (ingressId !== 'http:POST:/tools/invoke') {
    return [...MAX_TAGS];
  }

  const toolName = extractToolName(body);
  if (!toolName) {
    return [...MAX_TAGS];
  }

  return TOOL_SINK_TAGS[toolName]
    ? [...TOOL_SINK_TAGS[toolName]]
    : [...MAX_TAGS];
};
