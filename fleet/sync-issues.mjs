import fs from "node:fs";

const MARKER_PREFIX = "<!-- flightassistant-fleet-drift:";
const MARKER_SUFFIX = " -->";
// The sync step runs with the workflow's GITHUB_TOKEN. Anyone can put the marker in an issue, so only these are ours.
const BOT_LOGIN = "github-actions[bot]";

export function sanitizeKey(raw) {
  return String(raw || "fleet")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .slice(0, 120) || "fleet";
}

export function issueMarker(vehicleKey) {
  return `${MARKER_PREFIX}${sanitizeKey(vehicleKey)}${MARKER_SUFFIX}`;
}

export function extractMarkerKey(body) {
  if (typeof body !== "string") return null;
  const start = body.indexOf(MARKER_PREFIX);
  if (start === -1) return null;
  const end = body.indexOf(MARKER_SUFFIX, start + MARKER_PREFIX.length);
  if (end === -1) return null;
  return body.slice(start + MARKER_PREFIX.length, end).trim() || null;
}

const LEVEL_RANK = { watch: 1, alert: 2 };

function oneLine(value) {
  return String(value ?? "").replace(/[\r\n]+/g, " ").trim();
}

function issueBody(key, name, level, vehicle, dashboardUrl) {
  const lines = [issueMarker(key), `## Fleet drift detected on \`${name}\` (${level.toUpperCase()})`, ""];

  const alerts = Array.isArray(vehicle.alerts) ? vehicle.alerts : [];
  if (alerts.length > 0) {
    lines.push("### Active alerts");
    for (const a of alerts) {
      const msg = oneLine(a.message || a.label || a.metric || "Drift detected");
      const next = a.action ? ` — _Next:_ ${oneLine(a.action)}` : "";
      lines.push(`- **[${oneLine(a.level || "watch").toUpperCase()}]** ${msg}${next}`);
    }
    // The API sends only the worst few alerts of each vehicle.
    const more = Number(vehicle.alert_count || 0) - alerts.length;
    if (more > 0) lines.push(`- …and ${more} more on the dashboard.`);
    lines.push("");
  }

  const insights = (Array.isArray(vehicle.insights) ? vehicle.insights : []).filter((i) => i?.title);
  if (insights.length > 0) {
    lines.push("### Insights");
    for (const i of insights) {
      const detail = i.detail ? ` — ${oneLine(i.detail)}` : "";
      const next = i.action ? ` _Next:_ ${oneLine(i.action)}` : "";
      lines.push(`- **${oneLine(i.title)}**${detail}${next}`);
    }
    lines.push("");
  }

  if (dashboardUrl) lines.push(`View full vehicle trends in [FlightAssistant](${dashboardUrl}).`);
  return lines.join("\n").trimEnd() + "\n";
}

/**
 * Pure planner. `fleet` is the fleet health of every vehicle (`fa fleet --format json`), not the digest:
 * the digest is filtered by min-level and cannot tell a healthy vehicle from one without data.
 * An issue is closed only when its vehicle is `ok` and none of its flights still lacks health metrics.
 */
export function planIssueOps(fleet, existingIssues, { labels = [], minLevel = "watch", dashboardUrl = "" } = {}) {
  const existingByKey = new Map();
  for (const issue of Array.isArray(existingIssues) ? existingIssues : []) {
    if (issue.pull_request || issue.user?.login !== BOT_LOGIN) continue;
    const key = extractMarkerKey(issue.body);
    if (key && !existingByKey.has(key)) existingByKey.set(key, issue);
  }

  const create = [];
  const update = [];
  const close = [];
  const kept = [];
  const createRank = minLevel === "alert" ? LEVEL_RANK.alert : LEVEL_RANK.watch;
  const seen = new Set();

  for (const vehicle of Array.isArray(fleet?.vehicles) ? fleet.vehicles : []) {
    if (!vehicle?.id) continue;
    const key = sanitizeKey(vehicle.id);
    seen.add(key);
    const status = String(vehicle.health?.status || "no_data").toLowerCase();
    const existing = existingByKey.get(key);

    if (LEVEL_RANK[status]) {
      const name = oneLine(vehicle.name || vehicle.id).replace(/`/g, "'");
      const title = `[FlightAssistant] Fleet drift (${status.toUpperCase()}): ${name}`;
      const body = issueBody(key, name, status, vehicle, dashboardUrl);
      if (existing) {
        if (existing.title !== title || (existing.body || "").replace(/\r\n/g, "\n").trim() !== body.trim()) {
          update.push({ issue_number: existing.number, title, body });
        }
      } else if (LEVEL_RANK[status] >= createRank) {
        create.push({ title, body, labels });
      }
    } else if (existing) {
      if (status === "ok" && vehicle.pending_metrics === 0) {
        close.push({
          issue_number: existing.number,
          comment:
            "FlightAssistant now reports no drift on this vehicle (status: **ok**). A logged maintenance event or a " +
            "tuning or firmware change restarts the baseline, and can also clear an alert. Closing automatically.",
        });
      } else {
        const reason = status === "ok" ? "some flights have no health metrics yet" : `status is ${status}`;
        kept.push({ issue_number: existing.number, reason });
      }
    }
  }

  for (const [key, issue] of existingByKey) {
    if (!seen.has(key)) kept.push({ issue_number: issue.number, reason: "its vehicle is not in this fleet" });
  }

  return { create, update, close, kept };
}

function readJson(path) {
  return JSON.parse(fs.readFileSync(path, "utf8"));
}

// Sets the step output issue_sync to `ok` or `failed`. A failure only warns, so the fleet check keeps its own result.
export async function syncFleetIssues({ github, context, core, fleetPath, digestPath, labelsCsv, minLevel }) {
  const failed = (message) => {
    core.setOutput("issue_sync", "failed");
    core.warning(message);
  };
  if (!fleetPath || !fs.existsSync(fleetPath)) return failed("Skipping fleet issue sync: no fleet health file.");
  let fleet;
  try {
    fleet = readJson(fleetPath);
  } catch (err) {
    return failed(`Skipping fleet issue sync: invalid fleet health JSON (${err?.message || err}).`);
  }
  if (!Array.isArray(fleet?.vehicles)) {
    return failed("Skipping fleet issue sync: the fleet health JSON has no vehicle list.");
  }
  let dashboardUrl = "";
  try {
    dashboardUrl = String(readJson(digestPath).dashboard_url || "");
  } catch {
    // Only the link in the issue body is missing.
  }

  const labels = String(labelsCsv || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  try {
    const existingIssues = await github.paginate(github.rest.issues.listForRepo, {
      owner: context.repo.owner,
      repo: context.repo.repo,
      state: "open",
      per_page: 100,
    });
    const ops = planIssueOps(fleet, existingIssues, { labels, minLevel, dashboardUrl });
    for (const item of ops.kept) core.info(`Kept fleet drift issue #${item.issue_number} open: ${item.reason}.`);

    for (const item of ops.create) {
      const payload = {
        owner: context.repo.owner,
        repo: context.repo.repo,
        title: item.title,
        body: item.body,
        ...(item.labels.length > 0 ? { labels: item.labels } : {}),
      };
      const created = await github.rest.issues.create(payload);
      core.info(`Created fleet drift issue #${created.data.number}: ${item.title}`);
    }
    for (const item of ops.update) {
      await github.rest.issues.update({
        owner: context.repo.owner,
        repo: context.repo.repo,
        issue_number: item.issue_number,
        title: item.title,
        body: item.body,
      });
      core.info(`Updated fleet drift issue #${item.issue_number}`);
    }
    for (const item of ops.close) {
      await github.rest.issues.createComment({
        owner: context.repo.owner,
        repo: context.repo.repo,
        issue_number: item.issue_number,
        body: item.comment,
      });
      await github.rest.issues.update({
        owner: context.repo.owner,
        repo: context.repo.repo,
        issue_number: item.issue_number,
        state: "closed",
      });
      core.info(`Closed resolved fleet drift issue #${item.issue_number}`);
    }
    core.setOutput("issue_sync", "ok");
  } catch (err) {
    failed(`Could not sync fleet drift issues (ensure 'issues: write' permission): ${err?.message || err}`);
  }
}
