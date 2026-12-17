// A small stand-in for the FlightAssistant API, used by the action's self-test workflow.
// It accepts uploads, says every flight is ready, and returns a canned report:
// logs with "vibration" in the file name get a high-severity finding, everything else is clean.
// GET /__uploads lists the file names it received, so the workflow can check what was analyzed.
import http from "node:http";

const PORT = Number(process.env.MOCK_PORT || 8787);
const KEY = process.env.MOCK_API_KEY || "fa_selftest_key";
const flights = new Map(); // id -> file name
let next = 1;

function report(id) {
  const fileName = flights.get(id) || "unknown.ulg";
  const bad = /vibration/i.test(fileName);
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
    coverage: { complete: true, evaluated: ["attitude", "battery", "estimator", "vibration"], not_logged: [], incomplete: [] },
    limitations: [],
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

  if (req.method === "GET" && url.pathname === "/__uploads") return send(200, { files: [...flights.values()] });
  if (req.method === "PUT" && url.pathname.startsWith("/upload/")) {
    res.writeHead(200);
    return res.end();
  }
  if (req.headers.authorization !== `Bearer ${KEY}`) {
    return send(401, { error: { code: "unauthorized", message: "Invalid key" } });
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  const body = raw && String(req.headers["content-type"]).includes("application/json") ? JSON.parse(raw) : {};
  const flight = (id, status) => ({ id, status, file_name: flights.get(id), created_at: new Date().toISOString(), links: {} });

  if (req.method === "POST" && url.pathname === "/v1/flights") {
    const id = `flt-selftest-${next++}`;
    flights.set(id, String(body.filename || "unknown.ulg"));
    return send(201, {
      ...flight(id, "awaiting_upload"),
      links: { process: `/v1/flights/${id}/process` },
      upload: { url: `http://127.0.0.1:${PORT}/upload/${id}`, method: "PUT", headers: {}, expires_at: "2099-01-01T00:00:00Z", max_bytes: 100000000 },
    });
  }
  let m = url.pathname.match(/^\/v1\/flights\/([^/]+)\/process$/);
  if (req.method === "POST" && m) return send(202, flight(m[1], "processing"));
  m = url.pathname.match(/^\/v1\/flights\/([^/]+)\/report$/);
  if (req.method === "GET" && m && flights.has(m[1])) return send(200, report(m[1]));
  m = url.pathname.match(/^\/v1\/flights\/([^/]+)$/);
  if (m && flights.has(m[1]) && (req.method === "GET" || req.method === "PATCH")) {
    return send(200, { ...flight(m[1], "ready"), ...(body.label ? { label: body.label } : {}) });
  }
  return send(404, { error: { code: "not_found", message: `${req.method} ${url.pathname}` } });
});

server.listen(PORT, "127.0.0.1", () => console.log(`Self-test API listening on http://127.0.0.1:${PORT}/v1`));
