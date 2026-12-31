#!/usr/bin/env bash
# Runs `fa analyze` for the flight-analysis action. Inputs arrive as FA_* environment variables.
# Outputs: exit_code (0 ok, 1 error, 2 usage, 3 CI gate failed), verdict, failure_reasons, finding_counts, report_path, eval_json_path, sarif_path, investigate_url, skipped, files.
set -uo pipefail

RUN_DIR="$(mktemp -d "${RUNNER_TEMP:-/tmp}/flightassistant-XXXXXX")"
REPORT="${RUN_DIR}/report.md"
EVAL_FILE="${RUN_DIR}/eval.json"
SARIF_FILE="${RUN_DIR}/results.sarif"
CLI_ERR="${RUN_DIR}/cli.err"
output() { echo "$1=$2" >> "${GITHUB_OUTPUT:-/dev/null}"; }

emit_eval_outputs() {
  local code="$1"
  if [[ -s "${EVAL_FILE}" ]]; then
    node -e '
      const fs = require("node:fs");
      const ev = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const outPath = process.argv[2];
      const emitAnns = process.argv[3] === "true";
      const esc = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
      const reasons = Array.isArray(ev.failure_reasons) ? ev.failure_reasons.join("; ").replace(/[\r\n]+/g, " ") : "";
      const counts = JSON.stringify(ev.finding_counts || {});
      const forceUrl = process.argv[4] === "true";
      let investigateUrl = (ev.failed || forceUrl) && typeof ev.investigate_url === "string" ? ev.investigate_url.replace(/[\r\n]+/g, "") : "";
      if (!investigateUrl && forceUrl && process.argv[5] && fs.existsSync(process.argv[5])) {
        const md = fs.readFileSync(process.argv[5], "utf8");
        const m = md.match(/https?:\/\/[^\s)]+\/flights\/[0-9a-f-]{8,}(?:\?[^\s)]*)?/i);
        if (m) investigateUrl = m[0].includes("chat=") ? m[0] : `${m[0]}?chat=new`;
      }
      if (outPath && outPath !== "/dev/null") {
        fs.appendFileSync(outPath, `verdict=${ev.verdict || "pass"}\nfailure_reasons=${reasons}\nfinding_counts=${counts}\ninvestigate_url=${investigateUrl}\n`);
      }
      if (emitAnns && Array.isArray(ev.annotations)) {
        for (const a of ev.annotations) {
          const level = a.level === "warning" ? "warning" : "error";
          process.stdout.write(`::${level}::${esc(a.message)}\n`);
        }
      }
    ' "${EVAL_FILE}" "${GITHUB_OUTPUT:-/dev/null}" "${FA_ANNOTATIONS:-true}" "${FA_ALWAYS_INVESTIGATE_URL:-false}" "${REPORT}"
  else
    if [[ "${code}" == "0" ]]; then
      output verdict "pass"
    else
      output verdict "fail"
    fi
    output failure_reasons ""
    output finding_counts "{}"
    output investigate_url ""
  fi
}

finish() {
  # $1 = exit code, $2 = skipped (true|false)
  { echo "<!-- flightassistant-report -->"; cat "${REPORT}"; } > "${REPORT}.tmp" && mv "${REPORT}.tmp" "${REPORT}"
  cat "${REPORT}" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
  output exit_code "$1"
  output report_path "${REPORT}"
  if [[ -s "${EVAL_FILE}" ]]; then
    output eval_json_path "${EVAL_FILE}"
  else
    output eval_json_path ""
  fi
  if [[ -s "${SARIF_FILE}" ]]; then
    output sarif_path "${SARIF_FILE}"
  else
    output sarif_path ""
  fi
  output skipped "$2"
  emit_eval_outputs "$1"
  exit 0
}

rm -f "${REPORT}" "${EVAL_FILE}" "${SARIF_FILE}" "${CLI_ERR}"

if [[ -z "${FLIGHTASSISTANT_API_URL:-}" ]]; then unset FLIGHTASSISTANT_API_URL; fi
if [[ -z "${FLIGHTASSISTANT_API_KEY:-}" ]]; then
  echo "::error::No FlightAssistant API key. Add one as a repository secret and pass it as api-key (secrets are not available to pull requests from forks)."
  printf '## FlightAssistant: **ERROR**\n\nNo API key was passed to the action.\n' > "${REPORT}"
  finish 1 false
fi

read -r -a ROOTS <<< "${FA_PATH}"
TARGETS=()

if [[ "${FA_CHANGED_ONLY:-false}" == "true" ]]; then
  BASE="${FA_CHANGED_BASE:-}"
  if [[ -z "${BASE}" && -n "${GITHUB_EVENT_PATH:-}" && -f "${GITHUB_EVENT_PATH}" ]]; then
    BASE="$(node -e '
      const e = require(process.argv[1]);
      process.stdout.write((e.pull_request && e.pull_request.base && e.pull_request.base.sha) || e.before || "");
    ' "${GITHUB_EVENT_PATH}")"
  fi
  if [[ -z "${BASE}" || "${BASE}" =~ ^0+$ ]]; then
    echo "::notice::No earlier commit to compare with (first push or manual run), so every log under '${FA_PATH}' is analyzed."
    TARGETS=("${ROOTS[@]}")
  else
    if ! git cat-file -e "${BASE}^{commit}" 2>/dev/null; then
      git fetch --no-tags --depth=1 origin "${BASE}" >/dev/null 2>&1
    fi
    if ! git cat-file -e "${BASE}^{commit}" 2>/dev/null; then
      echo "::warning::Could not read commit ${BASE}, so every log under '${FA_PATH}' is analyzed."
      TARGETS=("${ROOTS[@]}")
    else
      while IFS= read -r -d '' file; do
        shopt -s nocasematch
        if [[ "${file}" == *.ulg && -f "${file}" ]]; then TARGETS+=("${file}"); fi
        shopt -u nocasematch
      done < <(git diff -z --name-only --diff-filter=AMR "${BASE}" HEAD -- "${ROOTS[@]}")
      if [[ ${#TARGETS[@]} -eq 0 ]]; then
        printf '## FlightAssistant\n\nNo new or changed `.ulg` logs under `%s` since %s, so nothing was analyzed.\n' "${FA_PATH}" "${BASE:0:7}" > "${REPORT}"
        echo "No new or changed .ulg logs; skipping the analysis."
        output files 0
        finish 0 true
      fi
      echo "Analyzing ${#TARGETS[@]} new or changed log(s):"
      printf '  %s\n' "${TARGETS[@]}"
      output files "${#TARGETS[@]}"
    fi
  fi
else
  TARGETS=("${ROOTS[@]}")
fi

build_args() {
  ARGS=(analyze "${TARGETS[@]}" --md -o "${REPORT}" --eval-out "${EVAL_FILE}" --fail-on "${FA_FAIL_ON:-high}" --quiet --no-color)
  if [[ "${FA_RECURSIVE:-true}" == "true" ]]; then ARGS+=(--recursive); fi
  if [[ -n "${FA_LABEL:-}" ]]; then ARGS+=(--label "${FA_LABEL}"); fi
  if [[ -n "${FA_FAIL_IF:-}" ]]; then ARGS+=(--fail-if "${FA_FAIL_IF}"); fi
  if [[ -n "${FA_IGNORE:-}" ]]; then ARGS+=(--ignore "${FA_IGNORE}"); fi
  if [[ "${FA_FAIL_ON_NOT_EVALUATED:-false}" == "true" ]]; then ARGS+=(--fail-on-not-evaluated); fi
  if [[ -n "${FA_REQUIRE_CHECKS:-}" ]]; then ARGS+=(--require-checks "${FA_REQUIRE_CHECKS}"); fi
  if [[ -n "${FA_VEHICLE:-}" ]]; then ARGS+=(--vehicle "${FA_VEHICLE}"); fi
  if [[ "${FA_SARIF:-false}" == "true" ]]; then ARGS+=(--sarif "${SARIF_FILE}"); fi
  if [[ -n "${FA_WAIVERS_FILE:-}" ]]; then ARGS+=(--waivers-file "${FA_WAIVERS_FILE}"); fi
  if [[ -n "${FA_COMPARE_WITH:-}" ]]; then ARGS+=(--compare-with "${FA_COMPARE_WITH}"); fi
  if [[ -n "${FA_BASELINE_FILE:-}" ]]; then ARGS+=(--baseline-file "${FA_BASELINE_FILE}"); fi
  if [[ -n "${FA_PROMOTE_BASELINE:-}" ]]; then ARGS+=(--promote-baseline "${FA_PROMOTE_BASELINE}"); fi
  if [[ -n "${FA_COMPANION:-}" ]]; then ARGS+=(--companion "${FA_COMPANION}"); fi
}

run_cli() {
  if [[ -n "${FA_CLI_PATH:-}" ]]; then
    node "${FA_CLI_PATH}" "${ARGS[@]}" 2>"${CLI_ERR}"
  else
    npx --yes "@flightassistant/cli@${FA_CLI_VERSION:-^1.4.0}" "${ARGS[@]}" 2>"${CLI_ERR}"
  fi
  local rc=$?
  cat "${CLI_ERR}" >&2
  return "${rc}"
}

build_args
run_cli
CODE=$?

if [[ ! -s "${REPORT}" ]]; then
  printf '## FlightAssistant: **ERROR**\n\nThe analysis did not produce a report (exit code %s). See the job log.\n' "${CODE}" > "${REPORT}"
fi
finish "${CODE}" false
