#!/usr/bin/env bash
# Runs `fa analyze` for the flight-analysis action. Inputs arrive as FA_* environment variables.
# Outputs: exit_code (0 ok, 1 error, 3 findings at or above fail-on), report_path, skipped, files.
set -uo pipefail

REPORT="${RUNNER_TEMP:-/tmp}/flightassistant-report.md"
output() { echo "$1=$2" >> "${GITHUB_OUTPUT:-/dev/null}"; }
finish() {
  # $1 = exit code, $2 = skipped (true|false)
  { echo "<!-- flightassistant-report -->"; cat "${REPORT}"; } > "${REPORT}.tmp" && mv "${REPORT}.tmp" "${REPORT}"
  cat "${REPORT}" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
  output exit_code "$1"
  output report_path "${REPORT}"
  output skipped "$2"
  exit 0
}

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

ARGS=(analyze "${TARGETS[@]}" --md -o "${REPORT}" --fail-on "${FA_FAIL_ON}" --quiet --no-color)
if [[ "${FA_RECURSIVE:-true}" == "true" ]]; then ARGS+=(--recursive); fi
if [[ -n "${FA_LABEL:-}" ]]; then ARGS+=(--label "${FA_LABEL}"); fi

rm -f "${REPORT}"
if [[ -n "${FA_CLI_PATH:-}" ]]; then
  node "${FA_CLI_PATH}" "${ARGS[@]}"
else
  npx --yes "@flightassistant/cli@${FA_CLI_VERSION}" "${ARGS[@]}"
fi
CODE=$?
if [[ ! -s "${REPORT}" ]]; then
  printf '## FlightAssistant: **ERROR**\n\nThe analysis did not produce a report (exit code %s). See the job log.\n' "${CODE}" > "${REPORT}"
fi
finish "${CODE}" false
