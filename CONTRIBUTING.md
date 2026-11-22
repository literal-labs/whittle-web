# Contributing to Whittle Web

For your first local chat, follow the [setup guide](README.md#first-run-on-a-new-mac). If you're working on code, you can start with a checkout, Node.js 22 or later, Python 3, Make and Chrome. These checks run without a checkpoint, API key or Wikipedia download.

```sh
make test
make test-browser
```

The first command checks the offline manifest, chat tools, document handling, decoding and WebAssembly recurrence. The browser check starts a disposable Chrome profile, caches the app, stops its HTTP server, reopens the page offline and exercises the device and Wikipedia dialogs. It also hashes the files used for benchmark provenance while offline. Chrome is discovered at its standard macOS path or as `google-chrome` on Linux. Set `CHROME_BIN` to use a different executable.

## Make a change

1. Find the relevant module in the [source map](docs/architecture.md). Run `make serve` to see a change in the browser.
2. Edit the source. If you changed a shipped file, run `node tools/update-offline.mjs` and include the regenerated manifest. Re-run the portable and browser checks.
3. When changing application behaviour or a release check, run the hardware gate below. In the pull request, describe what a user sees and which checks you ran. Include screenshots for visible changes and the updated report for a changed build.

## Hardware release gate

On the tested Apple Silicon setup, install the release model and **both** pinned Wikipedia editions using the [first-run guide](README.md#first-run-on-a-new-mac). Run both commands from the repository root.

```sh
make check
make verify-gate
```

The gate runs real inference offline. Its 192 cases cross six questions with Thinking on/off, Local tools on/off, attachment availability and four Wikipedia edition selections. It also checks starter buttons, multi-turn conversations, and file suggestions through to their actual cited rows. An unavailable prerequisite can correctly leave a draft with a next step. The command prints the temporary run directory for diagnostics. A fully passing run replaces the [checked-in report](bench/results/private-workspace/example-matrix.json). The verification command checks coverage and the app and harness fingerprints.

GitHub Actions runs the portable tests, the offline browser check and saved-report verification on Linux for pushes and pull requests. Maintainers run the real hardware gate locally and commit its report for the revision under review. Contributors without the model can ask a maintainer for that run.

## Project files

Put new user-journey regressions under `tests/browser/`. Keep captured results with the run that produced them. Model checkpoints, downloaded Wikipedia editions and local dependency directories are ignored by Git. Update [NOTICE](NOTICE) when adding or replacing third-party code. The [benchmark guide](docs/benchmarks.md) covers performance work and explains which measurements to compare.
