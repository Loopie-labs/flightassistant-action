#!/usr/bin/env node
// Minimal mock sitl_gate CLI for flightassistant-action/sitl-gate self-tests.
import fs from "node:fs";

const args = process.argv.slice(2);
const getArg = (flag) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : "";
};

const reportJson = getArg("--report-json");
const summaryMd = getArg("--summary-md");
const minMarginReq = parseFloat(getArg("--min-health-margin") || "0");
const measuredMin = 0.42;
const passed = !(minMarginReq > measuredMin);

const report = {
  passed,
  status: passed ? "pass" : "fail",
  health_envelope: {
    overall_state: passed ? "NOMINAL" : "CAUTION",
    min_margin: measuredMin,
    limiting_margin: "tracking",
    margins: {
      propulsion: { margin: 0.99, reason_code: "propulsion.thrust_headroom" },
      estimator: { margin: 0.97, reason_code: "estimator.ekf_test_ratio" },
      vibration: { margin: 1.0, reason_code: "vibration.accel_p95" },
      power: { margin: 0.66, reason_code: "power.min_cell_v" },
      tracking: { margin: measuredMin, reason_code: "tracking.pos_err_p95" },
    },
  },
};

if (reportJson) fs.writeFileSync(reportJson, JSON.stringify(report, null, 2));
if (summaryMd) {
  fs.writeFileSync(
    summaryMd,
    `<!-- flightassistant-sitl-gate -->\n## FlightAssistant SITL Regression Gate: **${passed ? "PASS" : "FAIL"}**\n\n### HealthEnvelope Margins\n`,
  );
}
process.exit(passed ? 0 : 1);
