#!/usr/bin/env bash
set -euo pipefail

WORK_ROOT="${GITHUB_WORKSPACE:-$PWD}"
OUT_DIR="${RUNNER_TEMP:-/tmp}/fa-sitl-gate-$$"
mkdir -p "$OUT_DIR"

REPORT_JSON="$OUT_DIR/sitl_gate_report.json"
SUMMARY_MD="$OUT_DIR/sitl_gate_summary.md"

_rel_path() {
  local raw="$1"
  if [[ "$raw" == /* ]]; then
    echo "$raw"
  else
    echo "/work/${raw#./}"
  fi
}

BASELINE_USED="none"
AUTO_BASELINE_FILE=""
if [[ -n "${FA_BASELINE:-}" ]]; then
  BASELINE_USED="explicit"
elif [[ "${FA_AUTO_BASELINE:-true}" == "true" && -n "${FA_AUTO_BASELINE_PATH:-}" && -f "${FA_AUTO_BASELINE_PATH}" ]]; then
  BASELINE_USED="cache"
  AUTO_BASELINE_FILE="${FA_AUTO_BASELINE_PATH}"
fi

if [[ -n "${FA_GATE_CMD:-}" ]]; then
  ARGS=("$FA_ULOG" "--report-json" "$REPORT_JSON" "--summary-md" "$SUMMARY_MD")
  [[ -n "${FA_BAG:-}" ]] && ARGS+=("--bag" "$FA_BAG")
  if [[ "$BASELINE_USED" == "explicit" ]]; then
    ARGS+=("--baseline" "$FA_BASELINE")
  elif [[ "$BASELINE_USED" == "cache" ]]; then
    ARGS+=("--baseline" "$AUTO_BASELINE_FILE")
  fi
  [[ -n "${FA_MISSION:-}" ]] && ARGS+=("--mission" "$FA_MISSION")
  [[ -n "${FA_MIN_HEALTH_MARGIN:-}" ]] && ARGS+=("--min-health-margin" "$FA_MIN_HEALTH_MARGIN")
  [[ -n "${FA_MAX_MARGIN_DROP:-}" ]] && ARGS+=("--max-margin-drop" "$FA_MAX_MARGIN_DROP")
  [[ -n "${FA_MIN_OFFBOARD_RATE_HZ:-}" ]] && ARGS+=("--min-offboard-rate-hz" "$FA_MIN_OFFBOARD_RATE_HZ")
  [[ -n "${FA_MAX_VIO_LATENCY_MS:-}" ]] && ARGS+=("--max-vio-latency-ms" "$FA_MAX_VIO_LATENCY_MS")
  [[ -n "${FA_MAX_POS_ERR_P95_M:-}" ]] && ARGS+=("--max-pos-err-p95-m" "$FA_MAX_POS_ERR_P95_M")
  [[ -n "${FA_IGNORE_EVENTS:-}" ]] && ARGS+=("--ignore-events" "$FA_IGNORE_EVENTS")

  set +e
  # shellcheck disable=SC2086
  $FA_GATE_CMD "${ARGS[@]}"
  EXIT_CODE=$?
  set -e
else
  DOCKER_MOUNTS=(-v "${WORK_ROOT}:/work:ro" -v "${OUT_DIR}:/out")
  ARGS=("$(_rel_path "$FA_ULOG")" "--out" "/out/session" "--report-json" "/out/sitl_gate_report.json" "--summary-md" "/out/sitl_gate_summary.md")
  [[ -n "${FA_BAG:-}" ]] && ARGS+=("--bag" "$(_rel_path "$FA_BAG")")
  if [[ "$BASELINE_USED" == "explicit" ]]; then
    ARGS+=("--baseline" "$(_rel_path "$FA_BASELINE")")
  elif [[ "$BASELINE_USED" == "cache" ]]; then
    DOCKER_MOUNTS+=(-v "$(dirname "$AUTO_BASELINE_FILE"):/baseline:ro")
    ARGS+=("--baseline" "/baseline/$(basename "$AUTO_BASELINE_FILE")")
  fi
  [[ -n "${FA_MISSION:-}" ]] && ARGS+=("--mission" "$(_rel_path "$FA_MISSION")")
  [[ -n "${FA_MIN_HEALTH_MARGIN:-}" ]] && ARGS+=("--min-health-margin" "$FA_MIN_HEALTH_MARGIN")
  [[ -n "${FA_MAX_MARGIN_DROP:-}" ]] && ARGS+=("--max-margin-drop" "$FA_MAX_MARGIN_DROP")
  [[ -n "${FA_MIN_OFFBOARD_RATE_HZ:-}" ]] && ARGS+=("--min-offboard-rate-hz" "$FA_MIN_OFFBOARD_RATE_HZ")
  [[ -n "${FA_MAX_VIO_LATENCY_MS:-}" ]] && ARGS+=("--max-vio-latency-ms" "$FA_MAX_VIO_LATENCY_MS")
  [[ -n "${FA_MAX_POS_ERR_P95_M:-}" ]] && ARGS+=("--max-pos-err-p95-m" "$FA_MAX_POS_ERR_P95_M")
  [[ -n "${FA_IGNORE_EVENTS:-}" ]] && ARGS+=("--ignore-events" "$FA_IGNORE_EVENTS")

  set +e
  docker run --rm --network none \
    "${DOCKER_MOUNTS[@]}" \
    "${FA_IMAGE}" \
    "${ARGS[@]}"
  EXIT_CODE=$?
  set -e
fi

VERDICT="fail"
OVERALL_STATE="UNKNOWN"
MIN_MARGIN="-1.0"

if [[ -f "$REPORT_JSON" ]]; then
  PARSED="$(node -e '
    const fs = require("node:fs");
    const r = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const env = r.health_envelope || {};
    console.log([
      r.passed ? "pass" : "fail",
      env.overall_state || "UNKNOWN",
      env.min_margin !== undefined ? String(env.min_margin) : "-1.0",
    ].join("\t"));
  ' "$REPORT_JSON" 2>/dev/null || echo "fail	UNKNOWN	-1.0")"
  IFS=$'\t' read -r VERDICT OVERALL_STATE MIN_MARGIN <<< "$PARSED"
fi

if [[ -f "$SUMMARY_MD" && -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  cat "$SUMMARY_MD" >> "$GITHUB_STEP_SUMMARY"
fi

if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  {
    echo "exit_code=${EXIT_CODE}"
    echo "verdict=${VERDICT}"
    echo "overall_state=${OVERALL_STATE}"
    echo "min_margin=${MIN_MARGIN}"
    echo "report_json_path=${REPORT_JSON}"
    echo "summary_md_path=${SUMMARY_MD}"
    echo "baseline_used=${BASELINE_USED}"
  } >> "$GITHUB_OUTPUT"
fi

exit 0
