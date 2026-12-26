import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { issueMarker, planIssueOps, syncFleetIssues } from "../fleet/sync-issues.mjs";

// Shaped like GET /v1/fleet.
const vehicle = (id, status, extra = {}) => ({
  id, name: id.toUpperCase(), health: { status }, alerts: [], alert_count: 0, insights: [], pending_metrics: 0, ...extra,
});
const alert = (level, message) => ({ level, message, action: "Inspect it." });
const insight = {
  id: "vibration", level: "watch", title: "Vibration increased", detail: "Look for something loose.",
  action: "Check mounts.", metrics: [],
};
const bot = (number, id, extra = {}) => ({
  number, title: "old", body: `${issueMarker(id)}\nold`, user: { login: "github-actions[bot]" }, ...extra,
});

test("opens one issue per drifting vehicle and none for the others", () => {
  const fleet = {
    vehicles: [
      vehicle("a", "alert", { alerts: [alert("alert", "Motor 1 saturates."), alert("watch", "Vibration creeping up.")], alert_count: 2 }),
      vehicle("b", "watch", { alerts: [alert("watch", "Pack resistance up.")], alert_count: 1 }),
      vehicle("c", "ok"),
      vehicle("d", "learning"),
      vehicle("e", "no_data"),
    ],
  };
  const ops = planIssueOps(fleet, [], { labels: ["fleet-drift"], dashboardUrl: "https://flightassistant.app/vehicles" });
  assert.deepEqual(ops.create.map((c) => c.title), [
    "[FlightAssistant] Fleet drift (ALERT): A",
    "[FlightAssistant] Fleet drift (WATCH): B",
  ]);
  assert.ok(ops.create[0].body.includes(issueMarker("a")));
  assert.match(ops.create[0].body, /\[ALERT\]\*\* Motor 1 saturates\. — _Next:_ Inspect it\./);
  assert.match(ops.create[0].body, /Vibration creeping up\./);
  assert.match(ops.create[0].body, /flightassistant\.app\/vehicles/);
  assert.deepEqual(ops.create[0].labels, ["fleet-drift"]);
});

test("writes insights as text, and says how many alerts were left out", () => {
  const fleet = {
    vehicles: [vehicle("a", "alert", { alerts: [alert("alert", "One.")], alert_count: 7, insights: [insight] })],
  };
  const { body } = planIssueOps(fleet, []).create[0];
  assert.ok(!body.includes("[object Object]"));
  assert.match(body, /\*\*Vibration increased\*\* — Look for something loose\. _Next:_ Check mounts\./);
  assert.match(body, /and 6 more on the dashboard/);
});

test("min-level alert opens no watch issue, and does not close one that is already open", () => {
  const fleet = { vehicles: [vehicle("a", "watch"), vehicle("b", "watch"), vehicle("c", "alert")] };
  const ops = planIssueOps(fleet, [bot(1, "a")], { minLevel: "alert" });
  assert.deepEqual(ops.create.map((c) => c.title), ["[FlightAssistant] Fleet drift (ALERT): C"]);
  assert.deepEqual(ops.update.map((u) => u.issue_number), [1]);
  assert.equal(ops.close.length, 0);
});

test("closes only a vehicle that is ok with every flight computed", () => {
  const fleet = {
    vehicles: [
      vehicle("ok", "ok"),
      vehicle("pending", "ok", { pending_metrics: 3 }),
      vehicle("unsaid", "ok", { pending_metrics: undefined }),
      vehicle("learning", "learning"),
      vehicle("nodata", "no_data"),
    ],
  };
  const open = ["ok", "pending", "unsaid", "learning", "nodata", "gone"].map((id, i) => bot(i + 1, id));
  const ops = planIssueOps(fleet, open);
  assert.deepEqual(ops.close.map((c) => c.issue_number), [1]);
  assert.deepEqual(ops.kept.map((k) => k.issue_number), [2, 3, 4, 5, 6]);
  assert.equal(ops.create.length + ops.update.length, 0);
});

test("touches only issues the workflow bot opened", () => {
  const fleet = { vehicles: [vehicle("a", "alert"), vehicle("b", "ok")] };
  const others = [
    bot(9, "a", { user: { login: "a-stranger" } }),
    bot(8, "b", { user: { login: "a-stranger" } }),
    bot(7, "a", { pull_request: {} }),
    bot(6, "b", { user: undefined }),
  ];
  const ops = planIssueOps(fleet, others);
  assert.equal(ops.create.length, 1);
  assert.equal(ops.update.length + ops.close.length, 0);
});

test("leaves an unchanged issue alone", () => {
  const fleet = { vehicles: [vehicle("a", "alert", { insights: [insight] })] };
  const [made] = planIssueOps(fleet, []).create;
  const ops = planIssueOps(fleet, [bot(1, "a", { title: made.title, body: made.body.replace(/\n/g, "\r\n") })]);
  assert.equal(ops.create.length + ops.update.length + ops.close.length, 0);
});

test("syncFleetIssues calls GitHub, and changes nothing when it cannot read the fleet", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fa-sync-test-"));
  const write = (name, text) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, text, "utf8");
    return file;
  };
  const fleetPath = write("fleet.json", JSON.stringify({ vehicles: [vehicle("a", "alert"), vehicle("b", "watch"), vehicle("c", "ok")] }));
  const digestPath = write("digest.json", JSON.stringify({ dashboard_url: "https://example.test/vehicles" }));

  const calls = [];
  const github = {
    paginate: async () => [bot(21, "b"), bot(22, "c")],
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
  const outputs = [];
  const core = { info: () => {}, warning: (m) => warnings.push(m), setOutput: (name, value) => outputs.push(`${name}=${value}`) };
  const context = { repo: { owner: "Loopie-labs", repo: "demo" } };
  const run = (file) => syncFleetIssues({ github, context, core, fleetPath: file, digestPath, labelsCsv: "fleet-drift, ops" });

  await run(fleetPath);
  assert.equal(warnings.length, 0);
  assert.deepEqual(calls.map((c) => c[0]), ["create", "update", "comment", "update"]);
  assert.deepEqual(calls[0][1].labels, ["fleet-drift", "ops"]);
  assert.match(calls[0][1].body, /example\.test/);
  assert.equal(calls[3][1].state, "closed");

  await run(write("bad.json", "{not-json"));
  await run(write("digest-only.json", JSON.stringify({ badge: "HEALTHY", alerts: [] })));
  assert.equal(calls.length, 4);
  assert.equal(warnings.length, 2);

  github.rest.issues.create = async () => { throw new Error("Resource not accessible by integration"); };
  await run(fleetPath);
  assert.match(warnings[2], /issues: write/);
  assert.deepEqual(outputs, ["issue_sync=ok", "issue_sync=failed", "issue_sync=failed", "issue_sync=failed"]);

  fs.rmSync(dir, { recursive: true, force: true });
});
