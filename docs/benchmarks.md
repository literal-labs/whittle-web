# Measuring browser inference

## Reproduce the benchmarks

The M2 Pro scorecard contains the original and optimized timings, individual generation runs and native parity for all 15 workloads. Each completed starting-engine comparison links to its raw samples. [M2 Pro results](../bench/results/dovetail-m2-pro-release/RESULTS.md) · [Alternating implementation comparison](../bench/results/dovetail-m2-pro-policy/comparison.json)

A separate comparison runs the archive's compact checkpoint on the Mac and lists the original iPhone 17 Pro Max measurements for those weights. It reports native CPU parity and archived iPhone output agreement for each generation prompt. [Same-checkpoint iPhone comparison](../bench/results/compact-m2-pro-results.md)

Open **Model details → Benchmark** after the checkpoint loads. Choose a suite and sampling mode. Each workload gets its own conversation state. The prompt text, template, context depth, output limit and deterministic synthetic inputs come from the archived iOS MTP-0 jobs. Download the JSON for individual token IDs, timings and hashes or the CSV for per-run metrics. Archive mode includes the 30-second cooldown. Warm mode excludes one warm-up and keeps three measured runs.

The table reports engine TTFT, first visible answer text, completion, throughput and the 95th-percentile gap between delivered tokens. Chrome supplies the first presentation or render timestamp for the answer text inside the viewport. Other browsers can use a foreground animation frame with a viewport intersection check. For dense Dovetail, the panel checks natural continuations and deterministic synthetic outputs through 4,096 input tokens against the native CPU. The compact checkpoint has separate CPU and archived iPhone comparisons.

From this directory, Node 22+ can serve the demo, launch an isolated Chrome profile, verify the selected model and save a report in one command.

```sh
node tools/benchmark.mjs --engine auto --suite all --mode warm
```

The runner defaults to the compact checkpoint. For a matched desktop comparison specify the dense checkpoint and use the same file in both invocations. Pass `--suite counting`, `generation`, `parity`, `synthetic` or an archived job name for a shorter run. Use `--engine auto` for normal chat selection, `--engine resident-tiled` for greedy GPU decoding without drafts, or `--engine reference` for the original implementation. Add `--profile --suite profile-decode --mode single` for kernel and transfer measurements. Add `--qa` for ordinary chat timing, Stop, cancellation and state-reuse checks. The normal timed comparisons run with profiling disabled.

```sh
node tools/benchmark.mjs --model ~/models/dovetail-4-tok03500.2M.whittlebin --engine reference --suite counting --out /tmp/reference.json
node tools/benchmark.mjs --model ~/models/dovetail-4-tok03500.2M.whittlebin --engine auto --suite counting --out /tmp/candidate.json
node tools/compare.mjs /tmp/reference.json /tmp/candidate.json
```

The results distinguish first visible foreground frame, engine first token, end-to-end completion and engine throughput. Occluded first-frame observations are unavailable. Archived generation rates use the native count convention, including the first selected token and EOS. The stream metric uses the intervals between delivered tokens. The original counting baseline and the engineering log retain their historical measurement definitions. [Baseline](../baseline-dovetail-4.json) · [Engineering log](../PERFORMANCE_LOG.md)

For a compositor measurement in ordinary chat, add `--qa --paint`. This marks only the answer text, records its intersecting rectangle and captures the first presentation timestamp Chrome provides. Headless reports retain browser text paint separately from physical foreground timing. [Matched ordinary-chat paints](../bench/results/dovetail-m2-pro-release/text-paint-comparison.json) · [W3C paint timing](https://www.w3.org/TR/paint-timing/)

For the full before/after campaign, the following command freezes the demo and runner, runs the candidate in one fresh profile, then measures each reference workload in its own fresh profile. It writes a Markdown comparison, JSON, CSV and the frozen sources. Repeating the command resumes at the first unfinished report. Headless Chrome uses the real GPU and records throughput and engine TTFT. Omit `--headless` with the screen unlocked for foreground-frame timing. The optional native-engine path builds an independent CPU oracle for all synthetic output IDs outside the timed runs.

```sh
node tools/campaign.mjs --model ~/models/dovetail-4-tok03500.2M.whittlebin --candidate auto --headless --diagnostics --native-engine ~/dev/llm-engine --out bench/results/local-dovetail-run
```

Use a new output directory when benchmarking a different build. Add `--candidate-only` to record a challenger. To compare it against a previous starting-engine campaign, repeat the challenger command with `--reference-directory PATH` in place of `--candidate-only`. Add `--follow` to publish each comparison as the starting-engine runs finish. The runner checks the checkpoint, browser, GPU, workload, timing settings and generated tokens before reporting a speedup.

The `--diagnostics` option also runs ordinary chat and an instrumented first-text-paint check on both engines, then samples the selected engine's GPU stages. Each diagnostic runs in its own Chrome profile after the candidate throughput measurements. These samples appear in the same scorecard.

For a close comparison of two engines, `tools/interleave.mjs` runs the four generation prompts in alternating engine order. Supply `--a ENGINE --b ENGINE --model CHECKPOINT --out DIRECTORY --headless`. The result includes all 24 timed replies, per-prompt medians and the token-weighted decode rates.
