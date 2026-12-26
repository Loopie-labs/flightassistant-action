#!/usr/bin/env bash
# Runs `fa fleet` for the fleet drift monitor action. Inputs arrive as FA_* environment variables.
# Outputs: exit_code (0 ok, 1 error, 2 usage, 3 threshold breached), badge, alert_count, digest_json_path, report_path,
# and fleet_json_path (every vehicle's health, only when FA_OPEN_ISSUE is true).
set -uo pipefail

RUN_DIR="$(mktemp -d "${RUNNER_TEMP:-/tmp}/flightassistant-fleet-XXXXXX")"
DIGEST_JSON="${RUN_DIR}/digest.json"
REPORT="${RUN_DIR}/report.md"
FLEET_JSON="${RUN_DIR}/fleet.json"
CLI_ERR="${RUN_DIR}/cli.err"
output() { echo "$1=$2" >> "${GITHUB_OUTPUT:-/dev/null}"; }

finish() {
  local code="$1"
  if [[ -s "${REPORT}" ]]; then
    cat "${REPORT}" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
  fi
  output exit_code "${code}"
  output report_path "${REPORT}"
  if [[ -s "${DIGEST_JSON}" ]]; then
    output digest_json_path "${DIGEST_JSON}"
  else
    output digest_json_path ""
  fi
  exit 0
}

if [[ -z "${FLIGHTASSISTANT_API_URL:-}" ]]; then unset FLIGHTASSISTANT_API_URL; fi
if [[ -z "${FLIGHTASSISTANT_API_KEY:-}" ]]; then
  echo "::error::No FlightAssistant API key. Add one as a repository secret and pass it as api-key."
  printf '## FlightAssistant Fleet: **ERROR**\n\nNo API key was passed to the action.\n' > "${REPORT}"
  output badge "ERROR"
  output alert_count "0"
  finish 1
fi

run_cli() {
  if [[ -n "${FA_CLI_PATH:-}" ]]; then
    node "${FA_CLI_PATH}" "$@" 2>"${CLI_ERR}"
  else
    npx --yes "@flightassistant/cli@${FA_CLI_VERSION:-^1.4.0}" "$@" 2>"${CLI_ERR}"
  fi
  local rc=$?
  cat "${CLI_ERR}" >&2
  return "${rc}"
}

MIN_LEVEL="${FA_MIN_LEVEL:-watch}"
FAIL_ON="${FA_FAIL_ON:-none}"
NOTIFY_ON="${FA_NOTIFY_ON:-watch}"

DIGEST_ARGS=(fleet --min-level "${MIN_LEVEL}" --format json -o "${DIGEST_JSON}" --no-color)
if [[ -n "${FAIL_ON}" && "${FAIL_ON}" != "none" ]]; then
  DIGEST_ARGS+=(--fail-on "${FAIL_ON}")
fi

run_cli "${DIGEST_ARGS[@]}"
CODE=$?

if [[ -s "${DIGEST_JSON}" ]]; then
  if ! node -e '
    const fs = require("node:fs");
    let d;
    try {
      d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    } catch (err) {
      process.stderr.write(`Invalid fleet digest JSON: ${err.message}\n`);
      process.exit(1);
    }
    const reportPath = process.argv[2];
    const outPath = process.argv[3];
    const badge = String(d.badge || "HEALTHY").replace(/[\r\n]+/g, " ").trim();
    const count = Array.isArray(d.alerts) ? d.alerts.length : 0;
    const md = typeof d.markdown === "string" && d.markdown.trim()
      ? d.markdown.trimEnd() + "\n"
      : `### [${badge}] FlightAssistant Fleet Drift Digest\n\n${count} alert(s).\n`;
    fs.writeFileSync(reportPath, md, "utf8");
    if (outPath && outPath !== "/dev/null") {
      fs.appendFileSync(outPath, `badge=${badge}\nalert_count=${count}\n`);
    }
  ' "${DIGEST_JSON}" "${REPORT}" "${GITHUB_OUTPUT:-/dev/null}"; then
    rm -f "${DIGEST_JSON}"
    printf '## FlightAssistant Fleet: **ERROR**\n\nThe fleet digest JSON could not be parsed.\n' > "${REPORT}"
    output badge "ERROR"
    output alert_count "0"
    finish 1
  fi
else
  printf '## FlightAssistant Fleet: **ERROR**\n\nThe fleet check did not produce a digest (exit code %s). See the job log.\n' "${CODE}" > "${REPORT}"
  output badge "ERROR"
  output alert_count "0"
  finish "${CODE}"
fi

# The issue sync needs every vehicle's status. The digest above is filtered by min-level.
if [[ "${FA_OPEN_ISSUE:-false}" == "true" ]]; then
  run_cli fleet --format json -o "${FLEET_JSON}" --no-color
  FLEET_CODE=$?
  if [[ ${FLEET_CODE} -eq 0 && -s "${FLEET_JSON}" ]]; then
    output fleet_json_path "${FLEET_JSON}"
  else
    echo "::warning::Could not read fleet health (exit ${FLEET_CODE}), so no issues were changed."
    if [[ ${CODE} -eq 0 ]]; then CODE=1; fi
  fi
fi

if [[ -n "${FA_WEBHOOK_URL:-}" ]]; then
  WEBHOOK_ARGS=(fleet --webhook "${FA_WEBHOOK_URL}" --min-level "${MIN_LEVEL}" --notify-on "${NOTIFY_ON}" --no-color)
  if [[ -n "${FA_WEBHOOK_SECRET:-}" ]]; then
    WEBHOOK_ARGS+=(--webhook-secret "${FA_WEBHOOK_SECRET}")
  fi
  run_cli "${WEBHOOK_ARGS[@]}"
  WEBHOOK_CODE=$?
  if [[ ${WEBHOOK_CODE} -ne 0 ]]; then
    echo "::warning::FlightAssistant fleet webhook delivery failed (exit ${WEBHOOK_CODE})."
    if [[ ${CODE} -eq 0 ]]; then
      CODE=${WEBHOOK_CODE}
    fi
  fi
fi

finish "${CODE}"
