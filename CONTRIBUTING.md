# Contributing to Whittle Web

Thanks for helping. Bug reports, fixes and improvements are all welcome. Open an issue first for anything large, so we can agree on the approach before you write it.

## Set up

To run the app, follow [Run it locally](docs/run-locally.md). For the checks you also need Node.js 22 or later and Make. On a Mac, Make comes with Apple's command-line tools.

The everyday checks need no model, API key or Wikipedia download:

```sh
make test
make test-browser
```

`make test` checks the offline manifest, the chat tools, file handling, sampling, drafting and the WebAssembly recurrence, and runs the ZIM reader's unit tests. `make test-browser` starts Chrome with a throwaway profile, lets the app save itself, stops the server, reopens the page offline and goes through the device and Wikipedia dialogs. It finds Chrome at its usual macOS path or as `google-chrome` on Linux; set `CHROME_BIN` to use another.

## Make a change

1. Find the module in the [source map](docs/architecture.md#where-to-make-a-change). Run `make serve` to see your change in the browser.
2. If you changed a file the app ships, run `node tools/update-offline.mjs` and commit the regenerated `offline-manifest.mjs`.
3. Run `make test` and `make test-browser` again.
4. In the pull request, describe what a user will see and which checks you ran. Include screenshots for visible changes.

Put new user-journey tests in `tests/browser/`. Update [NOTICE](NOTICE) when you add or replace third-party code. Model files, Wikipedia downloads and dependency folders are ignored by Git.

## The release test

Changes to how the app behaves, or to the release test itself, must pass the release test before they ship. It runs the real model, offline, in Chrome, so it needs:

- an Apple silicon Mac with Chrome in `/Applications/Google Chrome.app`
- the release model in `~/whittle-bench/models/`, set up as in [Run it locally](docs/run-locally.md#2-get-the-model)
- both Wikipedia editions in `knowledge/`, downloaded as in [Offline Wikipedia](docs/offline-wikipedia.md#add-an-edition)

Then, from the repository root:

```sh
make check
make verify-gate
```

`make check` starts its own server and a throwaway Chrome profile, takes both offline before inference and runs 192 example configurations: six questions, each with Thinking on and off, Local tools on and off, files attached or not, and four choices of Wikipedia editions. It also checks the starter buttons, conversations of several turns, and file suggestions through to the rows they cite. Some configurations correctly stop before sending, leaving the draft in place with a next step. Leave it running until it prints `Release gate passed all 192 configurations`. It prints a temporary folder with the run's details.

A fully passing run replaces the saved report, [`bench/results/private-workspace/example-matrix.json`](bench/results/private-workspace/example-matrix.json). Commit that report with your change. `make verify-gate` is the quick check that the saved report matches the current app and test code, and it is what CI runs.

GitHub Actions runs `make test`, `make test-browser` and `make verify-gate` on Linux for every push and pull request. Maintainers run the full release test on their own hardware. If you don't have the model, say so in your pull request and a maintainer will run it.

## Other checks

These run parts of the release test on their own. They need the same model and editions, and write reports and screenshots to the folder you give:

```sh
node tools/check-offline-workspace.mjs --saved-model --out /tmp/whittle-offline-check
node tools/check-offline-workspace.mjs --checks starters,matrix --out /tmp/whittle-example-check
node tools/benchmark.mjs --download --interactive --headless --out /tmp/whittle-interactive.json
```

The first checks reopening a saved model offline, the second runs the starters and the example matrix, and the third checks the download, a native smoke test, the tools, thinking and the activity controls in one fresh profile. Focused runs like these never replace the saved release report.

For performance work, read [Benchmarks](docs/benchmarks.md) first. It explains which measurements to compare.
