# FlightAssistant GitHub Action

Upload PX4 `.ulg` flight logs to [FlightAssistant](https://flightassistant.app) in CI, write a summary to the GitHub job summary, keep one PR comment updated with findings, and fail the check when findings reach a severity threshold.

## Usage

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

      - uses: Loopie-labs/flightassistant-action@v1
        with:
          path: flight-logs
          api-key: ${{ secrets.FLIGHTASSISTANT_API_KEY }}
          changed-only: "true"
          fail-on: high
          label: ${{ github.ref_name }}@${{ github.sha }}
```

### Analyzing a log produced earlier in the job (e.g. SITL)

```yaml
- run: ./scripts/run_sitl_mission.sh   # produces out/flight.ulg
- uses: Loopie-labs/flightassistant-action@v1
  with:
    path: out/flight.ulg
    api-key: ${{ secrets.FLIGHTASSISTANT_API_KEY }}
    fail-on: high
```

## Inputs

| Input | Required | Default | Description |
| --- | --- | --- | --- |
| `path` | yes | — | A `.ulg` file or folder of `.ulg` files (space-separated list allowed). |
| `api-key` | yes | — | FlightAssistant API key (store as a repository secret). |
| `fail-on` | no | `high` | Fail when any finding is at or above `critical`, `high`, `medium`, `low`, or `none`. |
| `recursive` | no | `true` | Include `.ulg` files in subfolders when `path` is a folder. |
| `comment-on-pr` | no | `true` | Post or update a single PR summary comment (requires `pull-requests: write`). |
| `changed-only` | no | `false` | Analyze only `.ulg` files added or modified in this push or pull request. |
| `changed-base` | no | push `before` / PR base | Commit SHA to diff against when `changed-only` is `true`. |
| `label` | no | — | Optional label stored with the uploaded flight(s). |
| `cli-version` | no | `^1.2.0` | Version range of `@flightassistant/cli` run via `npx`. |
| `cli-path` | no | — | Optional path to a local CLI build (`cli/dist/cli.js`) for testing. |
| `api-url` | no | — | Optional FlightAssistant API base URL (for self-hosted deployments). |

## Outputs

| Output | Description |
| --- | --- |
| `exit-code` | `0` ok, `1` runtime/upload/auth error, `3` findings at or above `fail-on`. |
| `report-path` | Path to the generated Markdown report. |
| `skipped` | `true` when `changed-only` found no new or changed `.ulg` files. |
| `files` | Number of `.ulg` files analyzed when `changed-only` is `true`. |

## Data, Retention & Fork PRs

- Logs passed to this action are uploaded to FlightAssistant for analysis. Raw `.ulg` files are deleted 14 days after upload; derived reports remain until you delete the flight (`fa delete <id>`).
- Companion ROS bags are not uploaded or supported by this action.
- Pull requests from forks do not receive repository secrets, so the action fails rather than passing silently.

## License

Licensed under the [Apache License, Version 2.0](./LICENSE). See [CONTRIBUTING.md](./CONTRIBUTING.md) for DCO and trademark guidelines.
