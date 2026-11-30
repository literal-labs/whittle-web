# Benchmarks

Whittle has a benchmark panel in the app and a command-line runner that drives Chrome. Both run the same workloads: the prompts, chat template, context depths, output limits and synthetic inputs of the native engine's benchmark jobs, so browser and native numbers can be compared directly.

## In the app

Load the model, open Model details and choose Benchmark. Pick a suite and a sampling mode. Each workload gets its own conversation state. Warm mode runs one excluded warm-up and three measured runs; archive mode adds a 30-second cooldown between runs, as the native jobs do. Download the JSON for token IDs, timings and hashes, or the CSV for one row per run.

The table reports:

- engine time to first token
- time to the first visible answer text
- time to complete the reply
- throughput
- the 95th-percentile gap between delivered tokens

Chrome provides the first time the answer text is actually painted inside the viewport. In other browsers the panel falls back to an animation frame with a visibility check.

## From the command line

With Node 22 or later, this command serves the app, starts Chrome with a fresh profile, checks the model file and saves a report:

```sh
node tools/benchmark.mjs --engine auto --suite all --mode warm --out /tmp/whittle-bench.json
```

It uses the release model in `~/whittle-bench/models/` unless you pass `--model`.

| Option | Use it to |
| --- | --- |
| `--suite counting`, `generation`, `parity`, `synthetic` or a job name | run a shorter suite |
| `--engine auto` | use the runtime chat would pick |
| `--engine resident-tiled` | decode greedily on the GPU without drafting |
| `--engine reference` | use the compatible runtime |
| `--profile --suite profile-decode --mode single` | measure kernels and transfers (leave it off for timed comparisons) |
| `--qa` | time ordinary chat and check Stop, cancelling and state reuse |
| `--qa --paint` | also record when Chrome first paints the answer text |
| `--headless` | run without a window (the GPU is still used) |

To compare two runtimes on the same model, save a report from each and compare them:

```sh
node tools/benchmark.mjs --engine reference --suite counting --out /tmp/reference.json
node tools/benchmark.mjs --engine auto --suite counting --out /tmp/candidate.json
node tools/compare.mjs /tmp/reference.json /tmp/candidate.json
```

The reports keep first visible frame, engine first token, completion and engine throughput apart. Generation rates count tokens the way the native engine does, including the first selected token and the end-of-sequence token. If a window was hidden during a run, its first-frame figure is marked unavailable.

## A full campaign

`tools/campaign.mjs` freezes a copy of the app and the runner, measures the candidate in one fresh profile, then measures each reference workload in its own fresh profile. It writes a Markdown comparison, JSON, CSV and the frozen sources. Running the same command again resumes at the first unfinished report.

```sh
node tools/campaign.mjs --model ~/whittle-bench/models/whittle-9b.whittlebin --candidate auto \
  --headless --diagnostics --native-engine path/to/whittle-engine --out bench/results/my-run
```

- `--diagnostics` also times ordinary chat and the first painted text for both runtimes, and samples the GPU stages.
- `--native-engine` builds an independent CPU check of every synthetic output with [whittle-engine](https://github.com/literal-labs/whittle-engine), outside the timed runs.
- `--candidate-only` measures just the candidate. Later, pass `--reference-directory PATH` instead to compare it with an earlier campaign, and `--follow` to update the comparison as each reference run finishes.
- Leave out `--headless`, and keep the screen unlocked, to measure painted frames in the foreground.

Use a new output folder for each build. The runner checks the model, browser, GPU, workload, timing settings and generated tokens before it reports a speed-up.

For a close comparison of two runtimes, `tools/interleave.mjs` runs the four generation prompts in alternating order. Pass `--a ENGINE --b ENGINE --model FILE --out FOLDER --headless`. The result has all 24 timed replies, the median for each prompt and the token-weighted decode rates.

## Archived results

[`bench/results/`](../bench/results/) keeps the reports from past runs, each with the code and settings it used. Most were measured on an Apple M2 Pro with an earlier development checkpoint of the same architecture, so measure the release model yourself before comparing numbers. [`bench/results/compact-m2-pro-results.md`](../bench/results/compact-m2-pro-results.md) compares the browser on a Mac with the native engine on an iPhone 17 Pro Max.
