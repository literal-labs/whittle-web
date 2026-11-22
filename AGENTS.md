# Release gate

After changing shipped code, UI assets, model prompts, or the release checks, run `make check` on the finished tree. It requires the local Whittle 9B checkpoint, both pinned Wikipedia archives and Chrome with hardware WebGPU. Include the resulting `bench/results/private-workspace/example-matrix.json` with the change. A release requires all 192 example configurations, the real starter journeys, and the independent document and conversation checks to pass offline.

Use targeted checks while developing. `make test` and `make test-browser` run without weights. The source map is in `docs/architecture.md`, and `CONTRIBUTING.md` describes local and hosted checks. Before calling a release ready, run `make verify-gate` to confirm the saved passing report matches the current app and harness. Record meaningful failures and fixes in `PERFORMANCE_LOG.md`.
