# FlightAssistant GitHub Action

[![Self-Test](https://github.com/Loopie-labs/flightassistant-action/actions/workflows/self-test.yml/badge.svg)](https://github.com/Loopie-labs/flightassistant-action/actions/workflows/self-test.yml)
[![Release](https://img.shields.io/github/v/tag/Loopie-labs/flightassistant-action?label=version)](https://github.com/Loopie-labs/flightassistant-action/tags)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)

Upload PX4 `.ulg` (and optional ROS 2 `.mcap` / `.db3` / MAVSDK `.jsonl` companion) flight logs to [FlightAssistant](https://flightassistant.app) in CI, strip bulk camera/LiDAR sensors locally before any companion data leaves your runner, gate PRs with compound rules and suppressions, compare against baseline flights, and post one updated PR summary comment.

## Quick Start: Zero-Upload Offline SITL & 5-Margin Gate (No API Key)

Gate every pull request on 5 physical safety margins (**Propulsion, Estimator, Vibration, Power, Tracking**) completely offline on your CI runner (`--network none`, zero log uploads, automatic `main` baselines):

```yaml
- name: Offline SITL & 5-margin HealthEnvelope gate
  uses: Loopie-labs/flightassistant-action/sitl-gate@v2
  with:
    ulog: sitl-logs/flight.ulg
    min-health-margin: "0.35"
    max-margin-drop: "0.05"
```

Every PR gets one updated comment with a 1-line flight summary and 5-margin safety diff against `main` (see live example on [`flightassistant-action-demo#4`](https://github.com/Loopie-labs/flightassistant-action-demo/pull/4)):

> **Duration:** `44.2s` · **Armed:** `Yes (34.0s)` · **Airborne:** `Yes (29.9s, max 3.0 m)` · **PX4:** `v1.16.0 (multicopter)` · **Stack:** `px4_xrce_dds` (synced ±24.0 ms)
>
> | Subsystem | Status | Margin | Baseline Delta | Limiting Signal |
> | --- | --- | --- | --- | --- |
> | Propulsion | 🟢 NOMINAL | `1.00` | `+0.00` | `propulsion.motor_imbalance` |
> | Estimator | 🟢 NOMINAL | `0.97` | `+0.00` | `estimator.ekf_test_ratio` |
> | Vibration | 🟢 NOMINAL | `1.00` | `+0.00` | `vibration.accel_p95` |
> | Power | 🟢 NOMINAL | `0.66` | `+0.00` | `power.min_cell_v` |
> | Tracking | 🟢 NOMINAL | `0.43` | `+0.00` | `tracking.pos_err_p95` |

### Optional Stage 2 Escalation (Only on Failures)

Passing flights **never** leave your runner. Add `escalate-on-fail: "true"` + `api-key` to escalate *only* failing PR flights to FlightAssistant for full root-cause diagnosis, 1-click Web Chat investigation, and `verify_fix`:

```yaml
- uses: Loopie-labs/flightassistant-action/sitl-gate@v2
  with:
    ulog: sitl-logs/flight.ulg
    bag: sitl-logs/companion.mcap        # optional companion log
    min-health-margin: "0.35"
    max-margin-drop: "0.05"
    escalate-on-fail: "true"
    api-key: ${{ secrets.FLIGHTASSISTANT_API_KEY }}
```

> **Self-hosted runner tip:** If your simulator runs inside a root Docker container that bind-mounts `$GITHUB_WORKSPACE`, set `PYTHONDONTWRITEBYTECODE=1` in the container environment so Python does not leave root-owned `__pycache__` files behind for subsequent `actions/checkout` runs.

---

## Full Cloud Analysis Usage

Pin workflows to a released major tag (`@v2`, or an immutable release tag like `@v2.0.0`) rather than `@main`. 

```yaml
name: Flight log analysis

on:
  push:
    paths: ["flight-logs/**"]
  pull_request:
    paths: ["flight-logs/**"]

permissions:
  contents: read
  pull-requests: write   # only needed if comment-on-pr is true

jobs:
  analyze:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          lfs: true

      - uses: Loopie-labs/flightassistant-action@v2
        with:
          path: flight-logs
          api-key: ${{ secrets.FLIGHTASSISTANT_API_KEY }}
          changed-only: "true"
          fail-on: none
          fail-if: "critical>=1, high>=2"
          ignore: "vibration.expected_bench_*"
          fail-on-not-evaluated: "true"
          label: ${{ github.ref_name }}@${{ github.sha }}
```

### SITL + Companion MCAP + Baseline Regression Diff

Camera frames, point clouds, and LiDAR topics inside `.mcap` are stripped locally on the runner before upload so only lightweight boundary telemetry leaves CI:

```yaml
- run: ./scripts/run_sitl_mission.sh   # produces out/flight.ulg and out/companion.mcap
- uses: Loopie-labs/flightassistant-action@v2
  with:
    path: out/flight.ulg
    companion: out/companion.mcap
    compare-with: latest
    api-key: ${{ secrets.FLIGHTASSISTANT_API_KEY }}
    fail-if: "critical>=1, high>=1"
    fail-on-not-evaluated: "true"
```

### Tagged baselines and waivers

Save the flight from `main` as a baseline, then compare pull requests with it:

```yaml
- uses: Loopie-labs/flightassistant-action@v2
  with:
    path: out/flight.ulg
    api-key: ${{ secrets.FLIGHTASSISTANT_API_KEY }}
    promote-baseline: main/x500          # on main; then commit .flightassistant/baselines.json
    # compare-with: tag:main/x500        # on pull requests
    waivers-file: .flightassistant/waivers.json
```

A waiver stops applying after its `expires` date, and the report says so:

```json
[{ "pattern": "vibration.*", "expires": "2027-01-31", "issue": "#12", "reason": "New mounts on order" }]
```

### GitHub Code Scanning (SARIF)

Set `sarif: "true"` to upload a gate-aware SARIF 2.1.0 report. Only findings and coverage gaps that actually triggered a failing gate rule are emitted as `error`; non-gating findings on passing runs are emitted as `note`:

```yaml
- id: flight_gate
  uses: Loopie-labs/flightassistant-action@v2
  with:
    path: out/flight.ulg
    api-key: ${{ secrets.FLIGHTASSISTANT_API_KEY }}
    sarif: "true"

- if: always() && steps.flight_gate.outputs.sarif-path != ''
  uses: github/codeql-action/upload-sarif@v3
  with:
    sarif_file: ${{ steps.flight_gate.outputs.sarif-path }}
```

### Check a fix (`Loopie-labs/flightassistant-action/verify@v2`)

After a problem and its cause were recorded on a flight, check whether a new SITL or test flight still shows it:

```yaml
- uses: Loopie-labs/flightassistant-action/verify@v2
  with:
    path: out/after_fix.ulg
    verdict-flight-id: ${{ vars.PROBLEM_FLIGHT_ID }}   # the flight with the recorded problem
    vehicle: sim-x500                                  # simulators only, see below
    api-key: ${{ secrets.FLIGHTASSISTANT_API_KEY }}
```

The job passes only for `fixed`:

| `status` | Meaning |
| --- | --- |
| `fixed` | The problem was not seen on this one flight. A problem that comes and goes needs more flights. |
| `still_there` | The problem was measured again. |
| `change_not_made` | The problem was not seen, but the recommended setting is not in place. |
| `not_tested` | This flight cannot tell. The report says why. |

**Both flights must be of the same vehicle.** A flight controller writes its id into the log; simulators do not. Upload both
flights with the same `vehicle` name, also the first one (the main action has the same input). Without it the answer is always
`not_tested`. The new flight must also be flown after the problem was recorded.

Outputs: `exit-code` (`0` fixed, `3` any other status), `status`, `passed`, `report-path`, `result-json-path`.

### Scheduled Fleet Drift Monitor (`Loopie-labs/flightassistant-action/fleet@v2`)

Use the `fleet` sub-action on a cron schedule to monitor longitudinal vehicle drift (Team plan), send Slack/Discord digests, and optionally open/update one GitHub issue per drifting vehicle:

```yaml
- uses: Loopie-labs/flightassistant-action/fleet@v2
  with:
    api-key: ${{ secrets.FLIGHTASSISTANT_API_KEY }}
    min-level: watch
    fail-on: alert
    webhook-url: ${{ secrets.FLIGHTASSISTANT_WEBHOOK_URL }}
    open-issue: "true"
    issue-labels: fleet-drift
```

See [`examples/fleet-drift-digest.yml`](./examples/fleet-drift-digest.yml) for a complete scheduled workflow.

With `open-issue: "true"`:

- `min-level: alert` opens issues only for vehicles in alert. An issue already open stays up to date at watch.
- An issue closes only when its vehicle reports `ok` and all its flights have health metrics. It stays open while the
  vehicle is `learning` or has no data. A logged maintenance event or a tuning or firmware change can clear an alert.
- Only issues opened by `github-actions[bot]` are updated or closed.
- If you close an issue while its vehicle is still drifting, the next run opens a new one.
- A sync that fails, for example without `issues: write`, warns and does not fail the job. Check `issue-sync`.
- Do not run two syncs at once, or a vehicle can get two issues. The example workflow sets `concurrency`.
- Issues show vehicle names and drift messages. In a public repository, anyone can read them.

| Fleet Input / Output | Default | Description |
| --- | --- | --- |
| `api-key` *(required)* | — | FlightAssistant Team API key (`secrets.FLIGHTASSISTANT_API_KEY`). |
| `min-level` | `watch` | Minimum alert level to include: `all`, `watch`, or `alert`. |
| `fail-on` | `none` | Fail the job when fleet health reaches `watch` or `alert`. |
| `webhook-url` / `webhook-secret` | `""` | Optional Slack, Discord, or JSON incoming webhook URL and HMAC secret. |
| `notify-on` | `watch` | When to deliver the webhook: `always`, `watch`, or `alert`. |
| `open-issue` / `issue-labels` | `false` / `fleet-drift` | Open/update one issue per drifting vehicle and close it when the vehicle is `ok` (needs `issues: write`). |
| `api-url` | `""` | Optional FlightAssistant API base URL (for self-hosted deployments). |
| `cli-version` | `^1.4.0` | Version range of `@flightassistant/cli` run via `npx`. |
| Outputs | — | `exit-code`, `badge` (`HEALTHY`/`WATCH`/`ALERT`), `alert-count`, `digest-json-path`, `report-path`, `issue-sync` (`ok`/`failed`). |

## Inputs

| Input | Required | Default | Description |
| --- | --- | --- | --- |
| `path` | yes | — | A `.ulg` file or folder of `.ulg` files (space-separated list allowed). |
| `api-key` | yes | — | FlightAssistant API key (store as a repository secret). |
| `fail-on` | no | `high` | Fail when any finding is at or above `critical`, `high`, `medium`, `low`, or `none`. |
| `fail-if` | no | `""` | Compound severity rules (e.g. `critical>=1, high>=3`). |
| `ignore` | no | `""` | Comma-separated finding IDs or title globs to exclude from CI gating. |
| `fail-on-not-evaluated` | no | `false` | Fail when any capability is un-evaluated (`not_logged` or `incomplete`). To name the ones that matter, use `require-checks`. |
| `require-checks` | no | `""` | Comma-separated areas that must have been evaluated, e.g. `control,vibration`. Areas: `flight_context`, `estimator`, `propulsion`, `crash`, `control`, `vibration`, `electrical`, `sensor_health`, `navigation`, `configuration`, `fixed_wing`, `vtol`. Needs CLI 1.8.0. An evaluated area can still hold single checks that had nothing to look at on this flight. |
| `vehicle` | no | `""` | Name of the vehicle, for logs that do not say, as with simulators. Needs CLI 1.8.0. |
| `sarif` | no | `false` | Write a gate-aware SARIF 2.1.0 report at `sarif-path` for GitHub Code Scanning (only gate-failing items are emitted as `error`; needs CLI 1.9.0). |
| `waivers-file` | no | `""` | JSON file of findings to exclude, each with an optional expiry date, issue and reason. |
| `compare-with` | no | `""` | Baseline flight ID, `latest` or `tag:<name>` to append a regression diff table (single-flight runs only). |
| `baseline-file` | no | `.flightassistant/baselines.json` | JSON file that holds the tagged baselines. |
| `promote-baseline` | no | `""` | When the gate passes, save this flight as the baseline with this tag. |
| `companion` | no | `""` | Optional `.mcap`, `.db3`, or `.jsonl` companion log (bulk sensors stripped locally). |
| `annotations` | no | `true` | Emit GitHub workflow annotations (`::error::`/`::warning::`) from gate findings. |
| `recursive` | no | `true` | Include `.ulg` files in subfolders when `path` is a folder. |
| `comment-on-pr` | no | `true` | Post or update a single PR summary comment (requires `pull-requests: write`). |
| `changed-only` | no | `false` | Analyze only `.ulg` files added or modified in this push or pull request. |
| `changed-base` | no | push `before` / PR base | Commit SHA to diff against when `changed-only` is `true`. |
| `label` | no | — | Optional label stored with the uploaded flight(s). |
| `cli-version` | no | `^1.4.0` | Version range of `@flightassistant/cli` run via `npx`. |
| `cli-path` | no | — | Optional path to a local CLI build (`cli/dist/cli.js`) for testing. |
| `api-url` | no | — | Optional FlightAssistant API base URL (for self-hosted deployments). |

## Outputs

| Output | Description |
| --- | --- |
| `exit-code` | `0` ok, `1` runtime/upload/auth error, `2` usage error, `3` CI gate failed. |
| `verdict` | CI gate verdict (`pass` or `fail`). |
| `failure-reasons` | Semicolon-separated list of triggered CI gate rule(s). |
| `finding-counts` | JSON map of active finding counts by severity (`total`, `critical`, `high`, `medium`, `low`, `info`). |
| `report-path` | Path to the generated Markdown report. |
| `eval-json-path` | Path to the machine-readable CI gate evaluation JSON (verdict, finding counts, annotations, and reasons). |
| `sarif-path` | Path to the SARIF 2.1.0 report when `sarif` is `true`. |
| `investigate-url` | 1-click Web Chat deep-link prefilled with failing CI gate facts (empty when the gate passes; needs CLI 1.9.0). |
| `skipped` | `true` when `changed-only` found no new or changed `.ulg` files. |
| `files` | Number of `.ulg` files analyzed when `changed-only` is `true`. |

### Offline SITL & 5-Margin HealthEnvelope Gate (`./sitl-gate`)

See [Quick Start: Zero-Upload Offline SITL & 5-Margin Gate](#quick-start-zero-upload-offline-sitl--5-margin-gate-no-api-key) above.

| `sitl-gate` Input | Default | Description |
| --- | --- | --- |
| `ulog` *(required)* | — | Path to PX4 `.ulg` flight log. |
| `bag` | `""` | Optional companion `.mcap`, `.db3`, or `.jsonl` log. |
| `baseline` | `""` | Optional pinned `sitl_gate_report.json` (overrides `auto-baseline`). |
| `auto-baseline` | `true` | Automatically cache passing default-branch baselines and restore them on PRs. |
| `baseline-key` | `default` | Scenario key for `auto-baseline` caching when running multiple missions. |
| `min-health-margin` | `""` | Fail if any evaluated margin drops below this floor (`0.0..1.0`, e.g. `0.35`). |
| `max-margin-drop` | `""` | Fail if any evaluated margin drops more than this vs baseline (e.g. `0.05`). |
| `escalate-on-fail` | `false` | Escalate *only* failing flights to FlightAssistant Cloud/Enterprise for root-cause diagnosis. |
| `api-key` | `""` | FlightAssistant API key (used only when `escalate-on-fail` is `true` and the offline gate fails). |
| `comment-on-pr` | `true` | Post or update one PR comment (`pull-requests: write`). |

## Data, Retention & Fork PRs

- Raw `.ulg` files uploaded to FlightAssistant are covered by the 14-day retention policy; derived reports stay available until deleted (`fa delete <id>`).
- Companion `.mcap` bags passed via `companion:` have all camera, image, point-cloud, LiDAR, and VOXL image streams stripped locally on your runner before any companion bytes leave CI.
- Pull requests from forks do not receive repository secrets, so the action fails rather than passing silently.

## License

Licensed under the [Apache License, Version 2.0](./LICENSE). See [CONTRIBUTING.md](./CONTRIBUTING.md) for DCO and trademark guidelines.
