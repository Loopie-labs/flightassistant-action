# Guide for people and coding agents

**This repo is public.** A GitHub Action that uploads flight logs and checks the result. `action.yml` holds the inputs, `analyze.sh`
does the work with the `fa` command line tool from
[flightassistant-clients](https://github.com/Loopie-labs/flightassistant-clients). Rules for passing or failing belong in that tool.

- Customers use a major tag such as `@v2`, and some use `@main`, where a merge reaches them at once. Keep inputs and outputs working.
- Inputs come from pull requests. Pass them as quoted variables, never put them into a command.
- Never print the API key.
- Test: `.github/workflows/self-test.yml` runs the action against `test/mock-server.mjs`, without the real API. An input or output
  you add needs a step there.
- Sign-off of commits: see [CONTRIBUTING.md](CONTRIBUTING.md).
