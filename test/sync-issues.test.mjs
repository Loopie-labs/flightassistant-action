import assert from "node:assert/strict";
import test from "node:test";
import { issueMarker, planIssueOps } from "../fleet/sync-issues.mjs";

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

test("updates changed issues, skips unchanged ones, and closes resolved ones", () => {
  const initial = planIssueOps(sampleDigest, [], { labels: ["fleet-drift"] });
  const existing = [
    { number: 10, title: initial.create[0].title, body: initial.create[0].body },
    { number: 11, title: "[FlightAssistant] Fleet drift (WATCH): X500-Bravo", body: `${issueMarker("veh-x500-02")}\nold body` },
    { number: 12, title: "[FlightAssistant] Fleet drift (WATCH): X500-Charlie", body: `${issueMarker("veh-x500-03")}\nresolved` },
    { number: 13, title: "Unrelated issue", body: "No marker here" },
  ];

  const ops = planIssueOps(sampleDigest, existing, { labels: ["fleet-drift"] });
  assert.equal(ops.create.length, 0);
  assert.equal(ops.update.length, 1);
  assert.equal(ops.update[0].issue_number, 11);
  assert.equal(ops.close.length, 1);
  assert.equal(ops.close[0].issue_number, 12);
});
