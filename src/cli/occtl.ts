const ADMIN_TOKEN = process.env.OC_ADMIN_TOKEN;
const BASE_URL = process.env.OC_BASE_URL ?? 'http://127.0.0.1:8787';

const parseNumberFlag = (
  args: string[],
  name: '--ttl-ms' | '--attempt-budget',
  fallback: number
): number => {
  const index = args.indexOf(name);
  if (index === -1 || !args[index + 1]) {
    return fallback;
  }

  return Number(args[index + 1]);
};

const adminRequest = async (
  path: string,
  init?: RequestInit
): Promise<Response> => {
  const headers = new Headers(init?.headers);
  if (ADMIN_TOKEN) {
    headers.set('x-oc-admin-token', ADMIN_TOKEN);
  }

  return fetch(new URL(path, BASE_URL), {
    ...init,
    headers
  });
};

const main = async (): Promise<void> => {
  const [, , command, ...args] = process.argv;

  if (!command || ['pending', 'approve', 'deny'].includes(command) === false) {
    console.error('Usage: occtl pending | approve <decision_id> [--ttl-ms N --attempt-budget N] | deny <decision_id>');
    process.exit(1);
  }

  if (command === 'pending') {
    const response = await adminRequest('/admin/pending');
    const payload = await response.json();
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  const decisionId = args[0];
  if (!decisionId) {
    console.error('decision_id is required');
    process.exit(1);
  }

  const approve = command === 'approve';
  const ttlMs = parseNumberFlag(args, '--ttl-ms', 60000);
  const attemptBudget = parseNumberFlag(args, '--attempt-budget', 1);

  const response = await adminRequest('/admin/decide', {
    method: 'POST',
    headers: {
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      decision_id: decisionId,
      approve,
      ttl_ms: ttlMs,
      attempt_budget: attemptBudget
    })
  });

  const payload = await response.json();
  console.log(JSON.stringify(payload, null, 2));
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
