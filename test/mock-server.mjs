// A small stand-in for the FlightAssistant API, used by the action's self-test workflow.
// Logs with "vibration" get a high-severity finding; "missing_cov" omits battery coverage;
// companion attachments record byte sizes at GET /__companions and add a medium boundary finding.
import http from "node:http";

const PORT = Number(process.env.MOCK_PORT || 8787);
const KEY = process.env.MOCK_API_KEY || "fa_selftest_key";
const flights = new Map(); // id -> file name
const companions = []; // [{ id, bytes }]
const flightCompanions = new Set();
const orderedIds = [];
let next = 1;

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
