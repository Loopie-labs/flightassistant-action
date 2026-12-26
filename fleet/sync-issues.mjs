import fs from "node:fs";

const MARKER_PREFIX = "<!-- flightassistant-fleet-drift:";
const MARKER_SUFFIX = " -->";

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

function levelRank(level) {
  const norm = String(level || "").toLowerCase();
  if (norm === "alert") return 2;
  if (norm === "watch") return 1;
  return 0;
}

/**
 * Pure planner: given a FleetDigest JSON object and a list of existing open GitHub issues,
 * returns { create, update, close } operations keyed by vehicle id.
 */
export function planIssueOps(digest, existingIssues, { labels = [] } = {}) {
  const byVehicle = new Map();

  for (const a of Array.isArray(digest?.alerts) ? digest.alerts : []) {
    const rawId = a.vehicle_id || a.vehicle_name || "fleet";
    const key = sanitizeKey(rawId);
    const entry = byVehicle.get(key) || {
      key,
      name: String(a.vehicle_name || a.vehicle_id || "Fleet"),
      level: "watch",
      alerts: [],
      insights: [],
    };
    if (levelRank(a.level) > levelRank(entry.level)) {
      entry.level = String(a.level).toLowerCase();
    }
    entry.alerts.push(a);
    byVehicle.set(key, entry);
  }

  for (const v of Array.isArray(digest?.vehicles_needing_attention) ? digest.vehicles_needing_attention : []) {
    const rawId = v.id || v.name;
    if (!rawId) continue;
    const key = sanitizeKey(rawId);
    const insights = Array.isArray(v.insights) ? v.insights.map(String).filter(Boolean) : [];
    const existing = byVehicle.get(key);
    if (!existing) {
      byVehicle.set(key, {
        key,
        name: String(v.name || v.id),
        level: String(v.status || "watch").toLowerCase(),
        alerts: [],
        insights,
      });
    } else if (existing.insights.length === 0 && insights.length > 0) {
      existing.insights = insights;
    }
  }

  const existingByKey = new Map();
  for (const issue of Array.isArray(existingIssues) ? existingIssues : []) {
    if (issue.pull_request) continue;
    const key = extractMarkerKey(issue.body);
    if (key && !existingByKey.has(key)) {
      existingByKey.set(key, issue);
    }
  }

  const create = [];
  const update = [];
  const close = [];
  const dashboardUrl = typeof digest?.dashboard_url === "string" ? digest.dashboard_url : "";

  for (const entry of byVehicle.values()) {
    const levelUpper = entry.level.toUpperCase();
    const title = `[FlightAssistant] Fleet drift (${levelUpper}): ${entry.name}`;
    const lines = [
      issueMarker(entry.key),
      `## Fleet drift detected on \`${entry.name}\` (${levelUpper})`,
      "",
    ];
    if (entry.alerts.length > 0) {
      lines.push("### Active alerts");
      for (const a of entry.alerts) {
        const lvl = String(a.level || "watch").toUpperCase();
        const msg = String(a.message || a.label || a.metric || "Drift detected");
        const next = a.action ? ` — _Next:_ ${a.action}` : "";
        lines.push(`- **[${lvl}]** ${msg}${next}`);
      }
      lines.push("");
    } else if (entry.insights.length > 0) {
      lines.push("### Insights");
      for (const insight of entry.insights) {
        lines.push(`- ${insight}`);
      }
      lines.push("");
    }
    if (dashboardUrl) {
      lines.push(`View full vehicle trends in [FlightAssistant](${dashboardUrl}).`);
    }
    const body = lines.join("\n").trimEnd() + "\n";

    const existing = existingByKey.get(entry.key);
    if (existing) {
      if (existing.title !== title || (existing.body || "").trim() !== body.trim()) {
        update.push({ issue_number: existing.number, title, body });
      }
    } else {
      create.push({ title, body, labels });
    }
  }

  for (const [key, issue] of existingByKey.entries()) {
    if (!byVehicle.has(key)) {
      close.push({
        issue_number: issue.number,
        comment: `All fleet drift alerts for this vehicle are resolved (fleet status: **${digest?.badge || "HEALTHY"}**). Closing automatically.`,
      });
    }
  }

  return { create, update, close };
}

export async function syncFleetIssues({ github, context, core, digestPath, labelsCsv }) {
  if (!digestPath || !fs.existsSync(digestPath)) return;
  let digest;
  try {
    digest = JSON.parse(fs.readFileSync(digestPath, "utf8"));
  } catch (err) {
    core.warning(`Skipping fleet issue sync: invalid digest JSON (${err?.message || err}).`);
    return;
  }
  if (!digest || typeof digest !== "object" || !digest.badge) {
    core.warning("Skipping fleet issue sync: digest payload missing badge.");
    return;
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
    const ops = planIssueOps(digest, existingIssues, { labels });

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
  } catch (err) {
    core.warning(`Could not sync fleet drift issues (ensure 'issues: write' permission): ${err?.message || err}`);
  }
}
