# Notes for coding agents

Read [CONTRIBUTING.md](CONTRIBUTING.md) first. The source map is in [docs/architecture.md](docs/architecture.md).

While developing, run `make test` and `make test-browser`. Neither needs the model.

After changing shipped code, UI assets, model prompts or the release checks, run `node tools/update-offline.mjs`, then `make check` on the finished tree. `make check` needs the Whittle 9B model, both Wikipedia editions and Chrome with a hardware WebGPU adapter. Commit the regenerated `bench/results/private-workspace/example-matrix.json` with the change. A release needs all 192 example configurations, the starter journeys and the document and conversation checks to pass offline. Run `make verify-gate` before calling a change ready.
