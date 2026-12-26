import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { issueMarker, planIssueOps, syncFleetIssues } from "../fleet/sync-issues.mjs";

const sampleDigest = {
  badge: "ALERT",
  dashboard_url: "https://flightassistant.app/vehicles",
  alerts: [
    {
      vehicle_id: "veh-x500-01",
      vehicle_name: "X500-Alpha",
      level: "alert",
      message: "Motor 2 hover share drifted +8.4%.",
      action: "Inspect motor 2 arm.",
    },
    {
      vehicle_id: "veh-x500-02",
      vehicle_name: "X500-Bravo",
      level: "watch",
      message: "Pack resistance trending up.",
    },
  ],
  vehicles_needing_attention: [],
};

test("creates one issue per vehicle when none exist", () => {
  const ops = planIssueOps(sampleDigest, [], { labels: ["fleet-drift"] });
  assert.equal(ops.create.length, 2);
  assert.equal(ops.update.length, 0);
  assert.equal(ops.close.length, 0);
  assert.match(ops.create[0].title, /ALERT.*X500-Alpha/);
  assert.ok(ops.create[0].body.includes(issueMarker("veh-x500-01")));
  assert.deepEqual(ops.create[0].labels, ["fleet-drift"]);
});

test("merges multiple alerts for the same vehicle into one issue at highest severity", () => {
  const multi = {
    badge: "ALERT",
    alerts: [
      { vehicle_id: "veh-1", vehicle_name: "Quad-1", level: "watch", message: "Vibration creeping up." },
      { vehicle_id: "veh-1", vehicle_name: "Quad-1", level: "alert", message: "Motor 1 saturation > 15%." },
    ],
  };
  const ops = planIssueOps(multi, []);
  assert.equal(ops.create.length, 1);
  assert.match(ops.create[0].title, /\(ALERT\): Quad-1$/);
  assert.ok(ops.create[0].body.includes("Vibration creeping up."));
  assert.ok(ops.create[0].body.includes("Motor 1 saturation > 15%."));
});

test("renders vehicle insights when vehicles_needing_attention has no individual alerts", () => {
  const digest = {
    badge: "WATCH",
    alerts: [],
    vehicles_needing_attention: [
      { id: "veh-9", name: "VTOL-9", status: "watch", insights: ["Hover thrust and power up together."] },
    ],
  };
  const ops = planIssueOps(digest, []);
  assert.equal(ops.create.length, 1);
  assert.ok(ops.create[0].body.includes("Hover thrust and power up together."));
});

test("updates changed issues, skips unchanged ones, ignores PRs, and closes resolved ones", () => {
  const initial = planIssueOps(sampleDigest, [], { labels: ["fleet-drift"] });
  const existing = [
    { number: 10, title: initial.create[0].title, body: initial.create[0].body },
    { number: 11, title: "[FlightAssistant] Fleet drift (WATCH): X500-Bravo", body: `${issueMarker("veh-x500-02")}\nold body` },
    { number: 12, title: "[FlightAssistant] Fleet drift (WATCH): X500-Charlie", body: `${issueMarker("veh-x500-03")}\nresolved` },
    { number: 13, title: "Unrelated issue", body: "No marker here" },
    { number: 14, title: "PR mentioning marker", body: `${issueMarker("veh-x500-04")}`, pull_request: {} },
  ];

  const ops = planIssueOps(sampleDigest, existing, { labels: ["fleet-drift"] });
  assert.equal(ops.create.length, 0);
  assert.equal(ops.update.length, 1);
  assert.equal(ops.update[0].issue_number, 11);
  assert.equal(ops.close.length, 1);
  assert.equal(ops.close[0].issue_number, 12);
});

test("syncFleetIssues executes create, update, and close calls and guards malformed digests", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "fa-sync-test-"));
  const digestPath = path.join(tmpDir, "digest.json");
  fs.writeFileSync(digestPath, JSON.stringify(sampleDigest), "utf8");

  const calls = [];
  const github = {
    paginate: async () => [
      { number: 21, title: "Old", body: `${issueMarker("veh-x500-02")}\nstale` },
      { number: 22, title: "Resolved", body: `${issueMarker("veh-x500-99")}\nold` },
    ],
    rest: {
      issues: {
        listForRepo: () => {},
        create: async (p) => { calls.push(["create", p]); return { data: { number: 30 } }; },
        update: async (p) => { calls.push(["update", p]); },
        createComment: async (p) => { calls.push(["comment", p]); },
      },
    },
  };
  const warnings = [];
  const core = { info: () => {}, warning: (m) => warnings.push(m) };
  const context = { repo: { owner: "Loopie-labs", repo: "demo" } };

  await syncFleetIssues({ github, context, core, digestPath, labelsCsv: "fleet-drift, ops" });
  assert.equal(warnings.length, 0);
  assert.deepEqual(calls.map((c) => c[0]), ["create", "update", "comment", "update"]);
  assert.deepEqual(calls[0][1].labels, ["fleet-drift", "ops"]);
  assert.equal(calls[3][1].state, "closed");

  // Malformed digest must warn and NEVER close existing issues
  const badPath = path.join(tmpDir, "bad.json");
  fs.writeFileSync(badPath, "{not-json", "utf8");
  const prevLen = calls.length;
  await syncFleetIssues({ github, context, core, digestPath: badPath, labelsCsv: "" });
  assert.equal(calls.length, prevLen);
  assert.equal(warnings.length, 1);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
