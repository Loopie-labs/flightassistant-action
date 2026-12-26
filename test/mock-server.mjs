// A small stand-in for the FlightAssistant API, used by the action's self-test workflow.
// Logs with "vibration" get a high-severity finding; "missing_cov" omits battery coverage;
// companion attachments record byte sizes at GET /__companions and add a medium boundary finding.
import http from "node:http";

const PORT = Number(process.env.MOCK_PORT || 8787);
const KEY = process.env.MOCK_API_KEY || "fa_selftest_key";
const flights = new Map(); // id -> file name
const companions = []; // [{ id, bytes }]
const webhooks = []; // [{ webhook_url, min_level, notify_on, format }]
const flightCompanions = new Set();
const orderedIds = [];
let next = 1;

function fleetDigest(minLevel = "all") {
  const allAlerts = [
    {
      vehicle_id: "veh-x500-01",
      vehicle_name: "X500-Alpha",
      level: "alert",
      metric: "motor_imbalance",
      message: "Motor 2 hover share drifted +8.4% over the last 7 flights.",
      action: "Inspect motor 2 arm, prop balance, and ESC connectors.",
    },
    {
      vehicle_id: "veh-x500-02",
      vehicle_name: "X500-Bravo",
      level: "watch",
      metric: "pack_resistance",
      message: "Pack internal resistance trending up (+18% over 12 flights).",
      action: "Monitor cell sag under load.",
    },
  ];
  const alerts = minLevel === "alert" ? allAlerts.filter((a) => a.level === "alert") : allAlerts;
  const badge = alerts.some((a) => a.level === "alert")
    ? "ALERT"
    : alerts.some((a) => a.level === "watch")
      ? "WATCH"
      : "HEALTHY";
  return {
    event: "fleet.digest",
    badge,
    summary: { vehicles: 2, flights: 24, open_alerts: 1, open_watches: 1 },
    alerts,
    vehicles_needing_attention: alerts.map((a) => ({
      id: a.vehicle_id,
      name: a.vehicle_name,
      status: a.level,
      alert_count: 1,
      insights: [a.message],
    })),
    peer_outliers: [],
    battery_packs: [],
    dashboard_url: "https://flightassistant.app/vehicles",
    markdown: `### [${badge}] FlightAssistant Fleet Drift Digest\n\n2 vehicle(s) · 24 flights · 1 alert(s), 1 watch(es)\n`,
  };
}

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
      ? { complete: false, evaluated: ["attitude"], not_logged: ["battery_status"], incomplete: [], not_applicable: [] }
      : { complete: true, evaluated: ["attitude", "battery", "estimator", "vibration"], not_logged: [], incomplete: [], not_applicable: [] },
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
  if (req.method === "GET" && url.pathname === "/__webhooks") return send(200, { webhooks });
  if (req.method === "PUT" && url.pathname.startsWith("/upload/")) {
    res.writeHead(200);
    return res.end();
  }
  if (req.headers.authorization !== `Bearer ${KEY}`) {
    return send(401, { error: { code: "unauthorized", message: "Invalid key" } });
  }
  const raw = rawBuf.toString("utf8");
  const body = raw && String(req.headers["content-type"]).includes("application/json") ? JSON.parse(raw) : {};
  const flight = (id, status) => ({ id, status, file_name: flights.get(id), filename: flights.get(id), created_at: new Date().toISOString(), links: {} });

  if (req.method === "GET" && url.pathname === "/v1/fleet/digest") {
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
    orderedIds.push(id);
    return send(201, {
      ...flight(id, "awaiting_upload"),
      links: { process: `/v1/flights/${id}/process` },
      upload: { url: `http://127.0.0.1:${PORT}/upload/${id}`, method: "PUT", headers: {}, expires_at: "2099-01-01T00:00:00Z", max_bytes: 100000000 },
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
