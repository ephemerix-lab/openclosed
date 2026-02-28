#!/usr/bin/env bash

set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

TOTAL_CHECKS=10
CHECKS_PASSED=0
RESULT="FAIL"
BACKEND_PID=""
OC_PID=""
PRINCIPAL_SEQ=0
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/openclosed-smoke.XXXXXX")"
BACKEND_LOG="$TMP_DIR/backend.log"
OC_LOG="$TMP_DIR/openclosed.log"
PAYLOAD='{"tool":"web_fetch","args":{"url":"http://example.com"}}'

cleanup() {
  local status=$?
  trap - EXIT

  if [[ -n "$OC_PID" ]] && kill -0 "$OC_PID" 2>/dev/null; then
    kill "$OC_PID" 2>/dev/null || true
    wait "$OC_PID" 2>/dev/null || true
  fi

  if [[ -n "$BACKEND_PID" ]] && kill -0 "$BACKEND_PID" 2>/dev/null; then
    kill "$BACKEND_PID" 2>/dev/null || true
    wait "$BACKEND_PID" 2>/dev/null || true
  fi

  rm -rf "$TMP_DIR"

  if [[ "$RESULT" == "PASS" && "$status" -eq 0 ]]; then
    echo "SMOKE TEST PASS (${CHECKS_PASSED}/${TOTAL_CHECKS} checks)"
    exit 0
  fi

  echo "SMOKE TEST FAIL (${CHECKS_PASSED}/${TOTAL_CHECKS} checks passed)" >&2
  exit "${status:-1}"
}

trap cleanup EXIT

fail() {
  local message="$1"
  echo "FAIL: $message" >&2
  if [[ -f "$OC_LOG" ]]; then
    echo "--- OpenClosed log ---" >&2
    tail -n 40 "$OC_LOG" >&2 || true
  fi
  if [[ -f "$BACKEND_LOG" ]]; then
    echo "--- Backend log ---" >&2
    tail -n 20 "$BACKEND_LOG" >&2 || true
  fi
  exit 1
}

pass() {
  local message="$1"
  CHECKS_PASSED=$((CHECKS_PASSED + 1))
  echo "PASS ${CHECKS_PASSED}/${TOTAL_CHECKS}: $message"
}

contains() {
  local haystack="$1"
  local needle="$2"
  [[ "$haystack" == *"$needle"* ]]
}

json_field() {
  local path="$1"
  local input="$2"

  printf '%s' "$input" | node -e '
    const path = process.argv[1].split(".");
    let source = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      source += chunk;
    });
    process.stdin.on("end", () => {
      const data = JSON.parse(source);
      let value = data;
      for (const segment of path) {
        if (!segment) continue;
        value = value?.[segment];
      }
      if (value === undefined || value === null) {
        process.exit(2);
      }
      process.stdout.write(
        typeof value === "string" ? value : JSON.stringify(value)
      );
    });
  ' "$path"
}

next_principal() {
  PRINCIPAL_SEQ=$((PRINCIPAL_SEQ + 1))
  CURRENT_PRINCIPAL="dave_smoke_${PRINCIPAL_SEQ}"
}

wait_for_health() {
  local attempts=40
  local response=""

  for ((i = 1; i <= attempts; i += 1)); do
    if [[ -n "$OC_PID" ]] && ! kill -0 "$OC_PID" 2>/dev/null; then
      fail "OpenClosed exited before becoming healthy"
    fi
    if [[ -n "$BACKEND_PID" ]] && ! kill -0 "$BACKEND_PID" 2>/dev/null; then
      fail "Fake backend exited before OpenClosed became healthy"
    fi

    response="$(curl -sS http://127.0.0.1:3001/healthz 2>/dev/null || true)"
    if contains "$response" '"ok":true'; then
      return 0
    fi
    sleep 0.25
  done

  fail "OpenClosed did not become healthy on 127.0.0.1:3001"
}

start_backend() {
  node -e "require('http').createServer((req,res)=>{let b='';req.on('data',c=>b+=c);req.on('end',()=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({ok:true,method:req.method,url:req.url,body:b||null,headers:req.headers},null,2));});}).listen(3333, '127.0.0.1', ()=>console.log('fake backend on 127.0.0.1:3333'))" \
    >"$BACKEND_LOG" 2>&1 &
  BACKEND_PID=$!

  sleep 0.25
  if ! kill -0 "$BACKEND_PID" 2>/dev/null; then
    fail "Failed to start fake backend on 127.0.0.1:3333"
  fi
}

start_openclosed() {
  if [[ ! -x "./node_modules/.bin/tsx" ]]; then
    fail "Missing ./node_modules/.bin/tsx. Run npm install first."
  fi

  env \
    OPENCLAW_BASE_URL="http://127.0.0.1:3333" \
    OC_ADMIN_TOKEN="devtoken" \
    OC_BIND_PORT="3001" \
    ./node_modules/.bin/tsx src/server/index.ts \
    >"$OC_LOG" 2>&1 &
  OC_PID=$!

  wait_for_health
}

create_envelope() {
  local principal="$1"
  local payload="$2"
  local ttl_ms="$3"
  local attempt_budget="$4"
  local confirm_response decision_id pending_response approve_response envelope_id

  confirm_response="$(curl -sS -X POST http://127.0.0.1:3001/tools/invoke \
    -H 'content-type: application/json' \
    -H "x-oc-principal-id: ${principal}" \
    --data-binary "$payload")"

  if ! contains "$confirm_response" '"status":"confirm"'; then
    fail "Expected confirmation when creating envelope for ${principal}"
  fi

  decision_id="$(json_field "decision_id" "$confirm_response")" || fail "Missing decision_id for ${principal}"

  pending_response="$(curl -sS http://127.0.0.1:3001/admin/pending \
    -H 'x-oc-admin-token: devtoken')"
  if ! contains "$pending_response" "$decision_id"; then
    fail "Pending queue did not include decision ${decision_id}"
  fi

  approve_response="$(curl -sS -X POST http://127.0.0.1:3001/admin/decide \
    -H 'content-type: application/json' \
    -H 'x-oc-admin-token: devtoken' \
    --data-binary "{\"decision_id\":\"${decision_id}\",\"approve\":true,\"ttl_ms\":${ttl_ms},\"attempt_budget\":${attempt_budget}}")"

  envelope_id="$(json_field "envelope_id" "$approve_response")" || fail "Missing envelope_id for ${principal}"
  printf '%s' "$envelope_id"
}

start_backend
start_openclosed

next_principal
BASELINE_PRINCIPAL="$CURRENT_PRINCIPAL"
BASELINE_CONFIRM_FILE="$TMP_DIR/baseline-confirm.json"
BASELINE_CONFIRM_STATUS="$(curl -sS -o "$BASELINE_CONFIRM_FILE" -w "%{http_code}" -X POST http://127.0.0.1:3001/tools/invoke \
  -H 'content-type: application/json' \
  -H "x-oc-principal-id: ${BASELINE_PRINCIPAL}" \
  --data-binary "$PAYLOAD")"
BASELINE_CONFIRM="$(cat "$BASELINE_CONFIRM_FILE")"

[[ "$BASELINE_CONFIRM_STATUS" == "409" ]] || fail "Expected HTTP 409 for initial /tools/invoke without an envelope"
contains "$BASELINE_CONFIRM" '"status":"confirm"' || fail "Expected 409 confirm body for initial /tools/invoke"
BASELINE_DECISION_ID="$(json_field "decision_id" "$BASELINE_CONFIRM")" || fail "Missing decision_id in initial confirmation"
pass "/tools/invoke without envelope returns confirm with decision_id"

PENDING_RESPONSE="$(curl -sS http://127.0.0.1:3001/admin/pending \
  -H 'x-oc-admin-token: devtoken')"
contains "$PENDING_RESPONSE" "$BASELINE_DECISION_ID" || fail "Pending decisions did not include ${BASELINE_DECISION_ID}"
pass "/admin/pending lists the pending decision_id"

APPROVE_RESPONSE="$(curl -sS -X POST http://127.0.0.1:3001/admin/decide \
  -H 'content-type: application/json' \
  -H 'x-oc-admin-token: devtoken' \
  --data-binary "{\"decision_id\":\"${BASELINE_DECISION_ID}\",\"approve\":true,\"ttl_ms\":60000,\"attempt_budget\":3}")"
BASELINE_ENVELOPE_ID="$(json_field "envelope_id" "$APPROVE_RESPONSE")" || fail "Missing envelope_id from admin approval"
pass "/admin/decide approval returns an envelope_id"

ALLOW_RESPONSE="$(curl -sS -X POST http://127.0.0.1:3001/tools/invoke \
  -H 'content-type: application/json' \
  -H "x-oc-principal-id: ${BASELINE_PRINCIPAL}" \
  -H "x-oc-envelope-id: ${BASELINE_ENVELOPE_ID}" \
  --data-binary "$PAYLOAD")"
contains "$ALLOW_RESPONSE" '"ok": true' || fail "Expected proxied backend response"
contains "$ALLOW_RESPONSE" '"x-openclosed-proxied": "1"' || fail "Backend did not observe x-openclosed-proxied: 1"
pass "/tools/invoke with envelope proxies successfully"

next_principal
WRONG_PRINCIPAL="$CURRENT_PRINCIPAL"
WRONG_RESPONSE="$(curl -sS -X POST http://127.0.0.1:3001/tools/invoke \
  -H 'content-type: application/json' \
  -H "x-oc-principal-id: ${WRONG_PRINCIPAL}" \
  -H "x-oc-envelope-id: ${BASELINE_ENVELOPE_ID}" \
  --data-binary "$PAYLOAD")"
contains "$WRONG_RESPONSE" '"reason_code":"PRINCIPAL_MISMATCH"' || fail "Expected principal mismatch denial"
pass "Wrong principal is denied with PRINCIPAL_MISMATCH"

next_principal
BUDGET_PRINCIPAL="$CURRENT_PRINCIPAL"
BUDGET_ENVELOPE_ID="$(create_envelope "$BUDGET_PRINCIPAL" "$PAYLOAD" 60000 3)"
for attempt in 1 2 3; do
  ATTEMPT_RESPONSE="$(curl -sS -X POST http://127.0.0.1:3001/tools/invoke \
    -H 'content-type: application/json' \
    -H "x-oc-principal-id: ${BUDGET_PRINCIPAL}" \
    -H "x-oc-envelope-id: ${BUDGET_ENVELOPE_ID}" \
    --data-binary "$PAYLOAD")"
  contains "$ATTEMPT_RESPONSE" '"ok": true' || fail "Expected budget attempt ${attempt} to succeed"
done
ATTEMPT_EXHAUSTED_RESPONSE="$(curl -sS -X POST http://127.0.0.1:3001/tools/invoke \
  -H 'content-type: application/json' \
  -H "x-oc-principal-id: ${BUDGET_PRINCIPAL}" \
  -H "x-oc-envelope-id: ${BUDGET_ENVELOPE_ID}" \
  --data-binary "$PAYLOAD")"
contains "$ATTEMPT_EXHAUSTED_RESPONSE" '"reason_code":"ENVELOPE_BUDGET_EXHAUSTED"' || fail "Expected 4th attempt to exhaust the envelope budget"
pass "Envelope attempt budget exhaustion denies on the 4th call"

next_principal
EXPIRY_PRINCIPAL="$CURRENT_PRINCIPAL"
EXPIRY_ENVELOPE_ID="$(create_envelope "$EXPIRY_PRINCIPAL" "$PAYLOAD" 2000 1)"
sleep 3
EXPIRY_RESPONSE="$(curl -sS -X POST http://127.0.0.1:3001/tools/invoke \
  -H 'content-type: application/json' \
  -H "x-oc-principal-id: ${EXPIRY_PRINCIPAL}" \
  -H "x-oc-envelope-id: ${EXPIRY_ENVELOPE_ID}" \
  --data-binary "$PAYLOAD")"
contains "$EXPIRY_RESPONSE" '"reason_code":"ENVELOPE_EXPIRED"' || fail "Expected expired envelope to be denied"
pass "Expired envelopes are denied with ENVELOPE_EXPIRED"

next_principal
UNKNOWN_PRINCIPAL="$CURRENT_PRINCIPAL"
UNKNOWN_RESPONSE_FILE="$TMP_DIR/unknown-tool.json"
UNKNOWN_STATUS="$(curl -sS -o "$UNKNOWN_RESPONSE_FILE" -w "%{http_code}" -X POST http://127.0.0.1:3001/tools/invoke \
  -H 'content-type: application/json' \
  -H "x-oc-principal-id: ${UNKNOWN_PRINCIPAL}" \
  --data-binary '{"tool":"some_weird_unknown_tool","args":{}}')"
UNKNOWN_RESPONSE="$(cat "$UNKNOWN_RESPONSE_FILE")"
[[ "$UNKNOWN_STATUS" == "409" ]] || fail "Unknown tool should return HTTP 409"
contains "$UNKNOWN_RESPONSE" '"status":"confirm"' || fail "Unknown tool should require confirmation"
for tag in SESSION NET FS PROC EVAL CONFIG; do
  contains "$UNKNOWN_RESPONSE" "\"${tag}\"" || fail "Unknown tool confirmation was missing sink tag ${tag}"
done
pass "Unknown tools confirm with the max sink-tag set"

next_principal
PLUGIN_PRINCIPAL="$CURRENT_PRINCIPAL"
PLUGIN_RESPONSE="$(curl -sS -X POST http://127.0.0.1:3001/api/channels/something \
  -H 'content-type: application/json' \
  -H "x-oc-principal-id: ${PLUGIN_PRINCIPAL}" \
  --data-binary '{}')"
contains "$PLUGIN_RESPONSE" '"reason_code":"PLUGIN_ROUTE_UNDECLARED"' || fail "Undeclared plugin route should be denied"
pass "Undeclared plugin routes are denied"

next_principal
MALFORMED_PRINCIPAL="$CURRENT_PRINCIPAL"
MALFORMED_BODY_FILE="$TMP_DIR/malformed-body.json"
MALFORMED_STATUS="$(curl -sS -o "$MALFORMED_BODY_FILE" -w "%{http_code}" -X POST http://127.0.0.1:3001/tools/invoke \
  -H 'content-type: application/json' \
  -H "x-oc-principal-id: ${MALFORMED_PRINCIPAL}" \
  --data-binary '{"tool":"web_fetch","args": ')"
[[ "$MALFORMED_STATUS" == "400" ]] || fail "Malformed JSON should return HTTP 400"
POST_MALFORMED_HEALTH="$(curl -sS http://127.0.0.1:3001/healthz)"
contains "$POST_MALFORMED_HEALTH" '"ok":true' || fail "Server did not remain healthy after malformed JSON"
pass "Malformed JSON returns 400 and the server stays healthy"

RESULT="PASS"
