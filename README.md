OpenClosed is a standalone gateway process that sits in front of an OpenClaw instance and governs HTTP ingress. It applies envelope-based policy decisions, enforces bounded execution, records audit events, and proxies allowed requests to the backend.

It does not modify OpenClaw internals. It runs as a separate process and acts as a fail-closed boundary.

v0.1 scope

This first release focuses on HTTP ingress governance.

It covers /tools/invoke, /v1/responses, /v1/chat/completions, and plugin-owned HTTP routes. It implements envelope checks, a confirmation queue, attempt budgets, and append-only audit logging. It reverse proxies allowed requests to an OpenClaw backend.

WebSocket governance is intentionally out of scope for v0.1.

The design goal for this release is simple: no envelope, no execution.

Quickstart

Install dependencies:

npm install

Start a local fake backend:

node test/fixtures/fake-backend.mjs

In another terminal, start OpenClosed:

npm run dev

Trigger a governed request:

curl -i \
  -H 'content-type: application/json' \
  -H 'x-oc-principal-id: demo-user' \
  -d '{"tool":"nodes.run","args":{"cmd":"echo hi"}}' \
  http://127.0.0.1:8787/tools/invoke

The first request returns 409 with status: "confirm" and a decision_id.

Approve it:

OC_ADMIN_TOKEN=change-me OC_BASE_URL=http://127.0.0.1:8787 \
  npx tsx src/cli/occtl.ts approve <decision_id> --ttl-ms 60000 --attempt-budget 3

Repeat the same request with the returned x-oc-envelope-id header to receive the proxied backend response.

Smoke test

Run the local end-to-end smoke test:

npm run smoke

The script starts a fake backend on 127.0.0.1:3333, starts OpenClosed on 127.0.0.1:3001, waits for /healthz, exercises the approval flow and expected failure cases, and shuts both processes down automatically.

A passing run prints SMOKE TEST PASS.

Development
npm install
npm test