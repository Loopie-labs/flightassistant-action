#!/usr/bin/env bash
# Runs `fa verify` for the fix-verification action. Inputs arrive as FA_* environment variables.
# Outputs: exit_code (0 fixed, 1 error, 2 usage, 3 not fixed), status, passed, report_path, result_json_path.
set -uo pipefail

RUN_DIR="$(mktemp -d "${RUNNER_TEMP:-/tmp}/flightassistant-verify-XXXXXX")"
REPORT="${RUN_DIR}/report.md"
RESULT_JSON="${RUN_DIR}/verify.json"
CLI_ERR="${RUN_DIR}/cli.err"
output() { echo "$1=$2" >> "${GITHUB_OUTPUT:-/dev/null}"; }

finish() {
  local code="$1"
  if [[ -s "${REPORT}" ]]; then
    { echo "<!-- flightassistant-verify -->"; cat "${REPORT}"; } > "${REPORT}.tmp" && mv "${REPORT}.tmp" "${REPORT}"
    cat "${REPORT}" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
  fi
  output exit_code "${code}"
  output report_path "${REPORT}"
  if [[ -s "${RESULT_JSON}" ]]; then
    output result_json_path "${RESULT_JSON}"
  else
    output result_json_path ""
  fi
  exit 0
}

if [[ -z "${FLIGHTASSISTANT_API_URL:-}" ]]; then unset FLIGHTASSISTANT_API_URL; fi
if [[ -z "${FLIGHTASSISTANT_API_KEY:-}" ]]; then
  echo "::error::No FlightAssistant API key. Add one as a repository secret and pass it as api-key."
  printf '## FlightAssistant Fix Verification: **ERROR**\n\nNo API key was passed to the action.\n' > "${REPORT}"
  output status "error"
  output passed "false"
  finish 1
fi

if [[ -z "${FA_PATH:-}" || -z "${FA_VERDICT_FLIGHT_ID:-}" ]]; then
  echo "::error::Both path and verdict-flight-id are required."
  printf '## FlightAssistant Fix Verification: **ERROR**\n\nMissing required inputs `path` or `verdict-flight-id`.\n' > "${REPORT}"
  output status "error"
  output passed "false"
  finish 2
fi

ARGS=(verify "${FA_PATH}" --verdict-flight "${FA_VERDICT_FLIGHT_ID}" --md -o "${REPORT}" --eval-out "${RESULT_JSON}" --quiet --no-color)
if [[ -n "${FA_VERDICT_ID:-}" ]]; then ARGS+=(--verdict-id "${FA_VERDICT_ID}"); fi
if [[ -n "${FA_VEHICLE:-}" ]]; then ARGS+=(--vehicle "${FA_VEHICLE}"); fi
if [[ -n "${FA_LABEL:-}" ]]; then ARGS+=(--label "${FA_LABEL}"); fi

if [[ -n "${FA_CLI_PATH:-}" ]]; then
  node "${FA_CLI_PATH}" "${ARGS[@]}" 2>"${CLI_ERR}"
else
  npx --yes "@flightassistant/cli@${FA_CLI_VERSION:-^1.8.0}" "${ARGS[@]}" 2>"${CLI_ERR}"
fi
CODE=$?
cat "${CLI_ERR}" >&2

if [[ -s "${RESULT_JSON}" ]]; then
  if ! node -e '
    const fs = require("node:fs");
    let r;
    try {
      r = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    } catch (err) {
      process.stderr.write(`Invalid verification JSON: ${err.message}\n`);
      process.exit(1);
    }
    const outPath = process.argv[2];
    const status = String(r.status || "not_tested").replace(/[\r\n]+/g, " ").trim();
    const passed = r.passed === true || status === "fixed" ? "true" : "false";
    if (outPath && outPath !== "/dev/null") {
      fs.appendFileSync(outPath, `status=${status}\npassed=${passed}\n`);
    }
  ' "${RESULT_JSON}" "${GITHUB_OUTPUT:-/dev/null}"; then
    rm -f "${RESULT_JSON}"
    output status "error"
    output passed "false"
    CODE=1
  fi
else
  printf '## FlightAssistant Fix Verification: **ERROR**\n\nFix verification did not produce a result (exit code %s). See the job log.\n' "${CODE}" > "${REPORT}"
  output status "error"
  output passed "false"
fi

finish "${CODE}"
