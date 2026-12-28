// A small stand-in for the FlightAssistant API, used by the action's self-test workflow.
// Logs with "vibration" get a high-severity finding; "missing_cov" omits battery coverage;
// companion attachments record byte sizes at GET /__companions and add a medium boundary finding.
import http from "node:http";

const PORT = Number(process.env.MOCK_PORT || 8787);
const KEY = process.env.MOCK_API_KEY || "fa_selftest_key";
const EMPTY_FLEET_KEY = "fa_selftest_empty_fleet"; // an account without vehicles
const NO_FLEET_KEY = "fa_selftest_no_fleet"; // the digest works, GET /v1/fleet fails
const flights = new Map(); // id -> file name
const vehicleOf = new Map(); // id -> vehicle named at upload
const companions = []; // [{ id, bytes }]
const webhooks = []; // [{ webhook_url, min_level, notify_on, format }]
const flightCompanions = new Set();
const orderedIds = [];
let next = 1;

// Fleet data in the shape the real API sends. GET /v1/fleet lists every vehicle; the digest lists only those needing
// attention, keeps 10 alerts, and takes its badge from all alerts, whatever min_level asked for.
const vehicle = (id, name, status, extra = {}) => ({
  id, name, health: { status }, alerts: [], alert_count: 0, insights: [], pending_metrics: 0, ...extra,
});
const drifting = (id, name, level, metric, message, action, title) =>
  vehicle(id, name, level, {
    alerts: [{ metric, level, message, action }],
    alert_count: 1,
    insights: [{ id: metric, level, title, detail: message, action, metrics: [metric] }],
  });
const vehicles = [
  drifting("veh-x500-01", "X500-Alpha", "alert", "motor_imbalance",
    "Motor 2 hover share drifted +8.4% over the last 7 flights.", "Inspect motor 2 arm, prop balance, and ESC connectors.",
    "Motor 2 is working harder than before"),
  drifting("veh-x500-02", "X500-Bravo", "watch", "battery_ir_mohm",
    "Pack internal resistance trending up (+18% over 12 flights).", "Monitor cell sag under load.",
    "Battery pack resistance is rising"),
  vehicle("veh-x500-03", "X500-Charlie", "ok"),
  vehicle("veh-x500-04", "X500-Delta", "no_data", { pending_metrics: 2 }),
];
const fleetAlerts = vehicles.flatMap((v) => v.alerts.map((a) => ({ ...a, vehicle_id: v.id, vehicle_name: v.name })));
const fleetOverview = (empty = false) => ({
  engine_version: 1,
  summary: empty
    ? { vehicles: 0, flights: 0, open_alerts: 0, open_watches: 0, pending_metrics: 0 }
    : { vehicles: vehicles.length, flights: 24, open_alerts: 1, open_watches: 1, pending_metrics: 2 },
  vehicles: empty ? [] : vehicles,
  alerts: empty ? [] : fleetAlerts,
  peer_outliers: [],
  battery_packs: [],
});

function fleetDigest(minLevel = "all") {
  const levels = minLevel === "alert" ? ["alert"] : ["alert", "watch"];
  const alerts = fleetAlerts.filter((a) => levels.includes(a.level)).slice(0, 10);
  const badge = fleetAlerts.some((a) => a.level === "alert") ? "ALERT" : "WATCH";
  return {
    event: "fleet.digest",
    badge,
    summary: fleetOverview().summary,
    alerts,
    vehicles_needing_attention: vehicles
      .filter((v) => levels.includes(v.health.status))
      .map((v) => ({ id: v.id, name: v.name, status: v.health.status, alert_count: v.alert_count, insights: v.insights })),
    peer_outliers: [],
    battery_packs: [],
    dashboard_url: "https://flightassistant.app/vehicles",
    markdown: `### [${badge}] FlightAssistant Fleet Drift Digest\n\n4 vehicle(s) · 24 flights · 1 alert(s), 1 watch(es)\n`,
  };
}

// A stand-in for the GitHub issues API, for the fleet action's issue sync. GET /__issues shows every issue.
const seeded = (number, vehicleId, login) => ({
  number,
  state: "open",
  title: `Seeded ${vehicleId}`,
  body: `<!-- flightassistant-fleet-drift:${vehicleId} -->\nold body`,
  user: { login },
  comments: [],
});
const issues = [
  seeded(1, "veh-x500-02", "github-actions[bot]"), // still drifting: update
  seeded(2, "veh-x500-03", "github-actions[bot]"), // ok again: close
  seeded(3, "veh-x500-04", "github-actions[bot]"), // no data: keep open
  seeded(4, "veh-x500-01", "a-stranger"), // copied marker: leave alone
];

function githubIssues(req, url, body, send) {
  const match = url.pathname.match(/^\/repos\/[^/]+\/[^/]+\/issues(?:\/(\d+)(\/comments)?)?$/);
  if (!match) return false;
  const [, number, comments] = match;
  const issue = issues.find((i) => i.number === Number(number));
  if (req.method === "GET" && !number) send(200, issues.filter((i) => i.state === "open").reverse());
  else if (req.method === "POST" && !number) {
    const created = { number: issues.length + 1, state: "open", user: { login: "github-actions[bot]" }, comments: [], ...body };
    issues.push(created);
    send(201, created);
  } else if (issue && comments && req.method === "POST") {
    issue.comments.push(body.body);
    send(201, {});
  } else if (issue && !comments && req.method === "PATCH") {
    const { title = issue.title, body: text = issue.body, state = issue.state } = body;
    Object.assign(issue, { title, body: text, state });
    send(200, issue);
  } else send(404, { message: "Not Found" });
  return true;
}

// The names the real API uses.
const AREAS = ["flight_context", "estimator", "propulsion", "crash", "control", "vibration", "electrical", "sensor_health", "navigation", "configuration"];

function report(id) {
  const fileName = flights.get(id) || "unknown.ulg";
  const bad = /vibration/i.test(fileName);
  const missingCov = /missing_cov/i.test(fileName);
  const hasCompanion = flightCompanions.has(id);
  return {
    flight_id: id,
    generated_at: new Date().toISOString(),
    analyzer_version: "self-test",
    verdict: bad ? "finding" : "no_actionable_issues",
    summary: {
      headline: bad ? "Self-test data: vibration above the limit during the survey leg" : "Self-test data: no actionable issues",
      duration_s: bad ? 312 : 188,
      vehicle_type: "quadrotor",
    },
    findings: bad
      ? [{
          id: "vibration.imu_high",
          severity: "high",
          confidence: "high",
          title: "High vibration on IMU 0",
          t_start_s: 42.1,
          t_end_s: 95.3,
          detail: "Accelerometer vibration peaked at 38 m/s², above the 30 m/s² limit (self-test data).",
        }]
      : [],
    observations: [],
    recommended_actions: bad ? ["Check propeller balance and how the flight controller is mounted."] : [],
    coverage: missingCov
      ? { complete: false, evaluated: AREAS.filter((a) => a !== "electrical"), not_logged: ["electrical"], incomplete: [], not_applicable: ["fixed_wing", "vtol"] }
      : { complete: true, evaluated: AREAS, not_logged: [], incomplete: [], not_applicable: ["fixed_wing", "vtol"] },
    limitations: [],
    ...(hasCompanion
      ? {
          boundary: {
            tier: 1,
            stack_profile: "px4_xrce_dds",
            verdict: {
              origin: "nominal_boundary",
              confidence: "high",
              tier: 1,
              evidence: ["fmu.out.vehicle_local_position"],
              contributing: [],
              ruled_out: [],
              not_evaluated: [],
            },
            findings: [],
          },
        }
      : {}),
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
  const send = (status, body) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const chunks = [];
  for await (const c of req) chunks.push(Buffer.from(c));
  const rawBuf = Buffer.concat(chunks);

  if (req.method === "GET" && url.pathname === "/__uploads") return send(200, { files: [...flights.values()] });
  if (req.method === "GET" && url.pathname === "/__companions") return send(200, { companions });
  if (req.method === "GET" && url.pathname === "/__vehicles") return send(200, { vehicles: [...vehicleOf] });
  if (req.method === "GET" && url.pathname === "/__webhooks") return send(200, { webhooks });
  if (req.method === "GET" && url.pathname === "/__issues") return send(200, { issues });
  const raw = rawBuf.toString("utf8");
  const body = raw && String(req.headers["content-type"]).includes("application/json") ? JSON.parse(raw) : {};
  if (githubIssues(req, url, body, send)) return;
  if (req.method === "PUT" && url.pathname.startsWith("/upload/")) {
    res.writeHead(200);
    return res.end();
  }
  const key = String(req.headers.authorization || "").replace(/^Bearer /, "");
  if (![KEY, EMPTY_FLEET_KEY, NO_FLEET_KEY].includes(key)) {
    return send(401, { error: { code: "unauthorized", message: "Invalid key" } });
  }
  const flight = (id, status) => ({ id, status, file_name: flights.get(id), filename: flights.get(id), created_at: new Date().toISOString(), links: {} });

  if (req.method === "GET" && url.pathname === "/v1/fleet") {
    if (key === NO_FLEET_KEY) return send(403, { error: { code: "forbidden", message: "Self-test: no fleet health" } });
    return send(200, fleetOverview(key === EMPTY_FLEET_KEY));
  }
  if (req.method === "GET" && url.pathname === "/v1/fleet/digest") {
    if (key === EMPTY_FLEET_KEY) {
      return send(200, { event: "fleet.digest", badge: "HEALTHY", alerts: [], markdown: "### [HEALTHY] FlightAssistant Fleet Drift Digest\n" });
    }
    const minLevel = url.searchParams.get("min_level") || "all";
    return send(200, fleetDigest(minLevel));
  }
  if (req.method === "POST" && url.pathname === "/v1/fleet/digest/send") {
    const digest = fleetDigest(body.min_level || "all");
    webhooks.push({
      webhook_url: body.webhook_url,
      min_level: body.min_level,
      notify_on: body.notify_on,
      format: body.format,
    });
    return send(200, {
      sent: true,
      delivered: true,
      badge: digest.badge,
      matched_alerts: digest.alerts.length,
      reason: "delivered",
    });
  }
  if (req.method === "GET" && url.pathname === "/v1/flights") {
    return send(200, {
      flights: [...orderedIds].reverse().map((id) => ({ ...flight(id, "ready") })),
    });
  }
  if (req.method === "POST" && url.pathname === "/v1/flights") {
    const id = `flt-selftest-${next++}`;
    flights.set(id, String(body.filename || "unknown.ulg"));
    vehicleOf.set(id, body.manifest?.vehicle_id);
    orderedIds.push(id);
    return send(201, {
      ...flight(id, "awaiting_upload"),
      links: { process: `/v1/flights/${id}/process` },
      upload: { url: `http://127.0.0.1:${PORT}/upload/${id}`, method: "PUT", headers: {}, expires_at: "2099-01-01T00:00:00Z", max_bytes: 100000000 },
    });
  }
  if (req.method === "POST" && url.pathname === "/v1/tools/verify_fix") {
    const stillBad = /vibration/i.test(flights.get(body.flight_id) || "");
    // Like the real API: without a vehicle on both flights there is no answer.
    const sameVehicle = Boolean(vehicleOf.get(body.flight_id)) && vehicleOf.get(body.flight_id) === vehicleOf.get(body.verdict_flight_id);
    return send(200, {
      result: {
        status: !sameVehicle ? "not_tested" : stillBad ? "still_there" : "fixed",
        ...(sameVehicle ? {} : { why: "One of the logs does not say which vehicle it is, so it may be another one." }),
        results: [
          {
            expectation: "Peak accelerometer vibration stays below 30 m/s^2",
            kind: "signal",
            stat: "max",
            outcome: stillBad ? "not_met" : "met",
            before: 38.0,
            measured: stillBad ? 36.4 : 11.2,
          },
        ],
      },
    });
  }
  if (req.method === "POST" && url.pathname === "/v1/flights/compare") {
    return send(200, {
      flight_id_a: String(body.flight_id_a || "prev"),
      flight_id_b: String(body.flight_id_b || "curr"),
      findings_diff: { new_in_b: [], resolved_in_b: [], persistent_in_both: [] },
      kpi_deltas: [{ label: "Hover RMS vib (m/s^2)", status: "evaluated", a: 1.4, b: 1.5, delta: 0.1 }],
    });
  }
  let m = url.pathname.match(/^\/v1\/flights\/([^/]+)\/process$/);
  if (req.method === "POST" && m) return send(202, flight(m[1], "processing"));
  m = url.pathname.match(/^\/v1\/flights\/([^/]+)\/companion$/);
  if (req.method === "POST" && m && flights.has(m[1])) {
    flightCompanions.add(m[1]);
    companions.push({ id: m[1], bytes: rawBuf.byteLength });
    return send(200, { manifest: { companion_type: "mcap" }, sync: { sync_confidence: "high", offset_s: 0.01 } });
  }
  m = url.pathname.match(/^\/v1\/flights\/([^/]+)\/report$/);
  if (req.method === "GET" && m && flights.has(m[1])) return send(200, report(m[1]));
  m = url.pathname.match(/^\/v1\/flights\/([^/]+)$/);
  if (m && flights.has(m[1]) && (req.method === "GET" || req.method === "PATCH")) {
    return send(200, { ...flight(m[1], "ready"), ...(body.label ? { label: body.label } : {}) });
  }
  return send(404, { error: { code: "not_found", message: `${req.method} ${url.pathname}` } });
});

server.listen(PORT, "127.0.0.1", () => console.log(`Self-test API listening on http://127.0.0.1:${PORT}/v1`));
