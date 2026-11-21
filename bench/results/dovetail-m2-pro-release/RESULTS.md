# Whittle browser benchmark

Chrome/158.0.8127.36 · ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Version 26.7.2 (Build 25G332)) · dovetail-4-tok03500.2M.whittlebin.

Each cell shows the starting engine followed by resident-mtp-rms-kv-confidence. Values are medians of three measured runs after one excluded warm-up. Raw reports include each sample, minimum and maximum, token IDs, source hashes and hardware.

Completed 13 of 15 starting-engine workloads. The candidate delivered 5,949 generation tokens at 58.46 tok/s, weighted by token count. The target accepted 4,008 of 5,454 proposed tokens.

Loading in a fresh Chrome profile took 2.80 s and the first-use smoke check took 0.29 s. The runtime reported 2.13 GiB of owned GPU buffers after loading and up to 2.64 GiB during workloads. The runner read the file for SHA-256 before launch. OS file cache state and the driver’s physical footprint were unavailable.

| Workload | First visible (s) | Engine TTFT (s) | Complete (s) | Prompt tok/s | Decode tok/s | P95 token gap (ms) | Completion speedup | Candidate native parity |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| [counting](reference-counting.json) | — / — | 7.74 / 0.16 | 12.76 / 0.43 | 3.10 / 146.88 | 3.19 / 61.05 | 348.40 / 63.40 | 29.82× | pass |
| [gen_mtp0_code_greedy](reference-gen_mtp0_code_greedy.json) | — / — | 13.70 / 0.29 | 206.98 / 10.11 | 3.07 / 145.78 | 2.65 / 52.17 | 415.40 / 55.70 | Differs at token 51 | pass |
| [parity_short_mtp0](reference-parity_short_mtp0.json) | — / — | 7.55 / 0.17 | 24.51 / 1.30 | 3.05 / 133.88 | 3.01 / 45.11 | 354.20 / 52.80 | 18.80× | pass |
| [tg128](reference-tg128.json) | — / — | — / — | 43.44 / 4.30 | — / — | 2.95 / 29.78 | — / — | 10.10× | pass |
| [gen_mtp0_arith_greedy](reference-gen_mtp0_arith_greedy.json) | — / — | 20.04 / 0.40 | 214.18 / 8.88 | 3.04 / 154.27 | 2.64 / 60.39 | 417.10 / 56.70 | 24.11× | pass |
| [pp512](reference-pp512.json) | — / — | 185.53 / 3.10 | 185.54 / 3.10 | 2.76 / 165.35 | — / — | — / — | 59.88× | pass |
| [gen_mtp0_prose_greedy](reference-gen_mtp0_prose_greedy.json) | — / — | 8.12 / 0.20 | 199.86 / 11.42 | 3.08 / 127.75 | 2.67 / 45.63 | 412.60 / 54.20 | Differs at token 132 | pass |
| [parity_think_mtp0](reference-parity_think_mtp0.json) | — / — | 19.94 / 0.40 | 111.96 / 4.53 | 3.06 / 152.31 | 2.78 / 62.00 | 382.60 / 55.20 | 24.69× | pass |
| [ttft128](reference-ttft128.json) | — / — | 42.50 / 0.76 | 42.50 / 0.76 | 3.01 / 167.76 | — / — | — / — | 55.59× | pass |
| [gen_mtp0_copy_greedy](reference-gen_mtp0_copy_greedy.json) | — / — | 173.81 / 2.94 | 370.06 / 7.34 | 2.79 / 165.15 | 2.28 / 101.56 | 474.40 / 122.80 | 50.41× | pass |
| [ttft512](reference-ttft512.json) | — / — | 185.14 / 3.13 | 185.15 / 3.13 | 2.77 / 163.39 | — / — | — / — | 59.06× | pass |
| [parity_long_mtp0](reference-parity_long_mtp0.json) | — / — | 1656.61 / 19.35 | 1759.50 / 22.56 | 1.80 / 154.45 | 1.24 / 40.22 | 829.70 / 67.60 | 77.99× | pass |
| [ttft1024](reference-ttft1024.json) | — / — | 408.95 / 6.34 | 408.96 / 6.34 | 2.50 / 161.44 | — / — | — / — | 64.45× | pass |
| ttft4096 | — / — | — / 28.26 | — / 28.26 | — / 144.96 | — / — | — / — | Pending | pass |
| depth4096 | — / — | — / 28.25 | — / 34.67 | — / 144.97 | — / 19.97 | — / — | Pending | pass |

A dash indicates an unavailable metric. Headless and screen-locked runs have no physical first-frame observation. Decode throughput uses the archived token-count convention. Speedups require identical deterministic outputs. Token difference indices start at zero.

[Candidate samples](candidate.json) · [CSV](candidate.csv) · [Comparison data](comparison.json) · [Frozen sources](campaign.json)

[Native parity by workload](native-parity.json) · [Native synthetic tokens](source/bench/fixtures/dovetail-synthetic.json)

[Mac power and thermal observations](host-observations.jsonl)

Across 13 fresh starting-engine profiles, median cold load took 2.10 s and first-use verification took 1.67 s.

## Individual generation runs

Each cell lists the three timed decode rates in run order, in tokens/s. The token counts include EOS when present.

| Prompt | Candidate output tokens per run | Starting engine | Candidate |
|---|---:|---:|---:|
| gen_mtp0_code_greedy | 512, 512, 512 | 2.69, 2.64, 2.65 | 51.78, 52.36, 52.17 |
| gen_mtp0_arith_greedy | 512, 512, 512 | 2.64, 2.64, 2.63 | 60.39, 60.88, 60.14 |
| gen_mtp0_prose_greedy | 512, 512, 512 | 2.67, 2.67, 2.67 | 45.63, 45.46, 45.67 |
| gen_mtp0_copy_greedy | 447, 447, 447 | 2.27, 2.28, 2.28 | 101.14, 101.56, 102.33 |

Across 4 generation prompts with completed starting-engine runs, token-weighted decode was 2.56 tok/s on the starting engine and 58.46 tok/s on the candidate. These figures include every generated token from those prompts.

For identical continuations on gen_mtp0_arith_greedy, gen_mtp0_copy_greedy, both engines delivered 2,877 timed tokens. Total reply time improved 36.06×, and token-weighted decode improved 30.35×.

## First painted answer text

The browser reported a presentation or render timestamp for answer text intersecting the viewport. Each cell lists the three timed observations in milliseconds. A dash means the browser supplied no observation.

| Workload | Engine first token (ms) | Browser text paint (ms) |
|---|---:|---:|
| counting | 164, 164, 163 | 185, 169, 167 |
| gen_mtp0_code_greedy | 288, 286, 291 | 298, 293, 299 |
| parity_short_mtp0 | 172, 172, 174 | 175, 175, 176 |
| gen_mtp0_arith_greedy | 400, 395, 391 | 409, 409, 397 |
| gen_mtp0_prose_greedy | 195, 200, 196 | 202, 208, 221 |
| parity_think_mtp0 | 392, 414, 401 | 398, 420, 407 |
| gen_mtp0_copy_greedy | 2937, 2937, 2945 | 2947, 2946, 2956 |
| parity_long_mtp0 | 19313, 19353, 19478 | 19329, 19369, 19502 |

These frames were presented by headless Chrome. The physical display was unavailable.

## Where decode time went

These totals cover the three timed replies per prompt. Verification time includes waiting for the target GPU result. A draft contributes to delivered throughput only after the target accepts it.

| Prompt | Accepted / proposed | Positions committed per target verification | Decode time in target verification | Decode time drafting | Decode time replaying |
|---|---:|---:|---:|---:|---:|
| gen_mtp0_code_greedy | 945 / 1434 | 2.62 | 88.2% | 10.9% | 0.5% |
| gen_mtp0_arith_greedy | 1089 / 1458 | 3.47 | 86.4% | 12.0% | 1.1% |
| gen_mtp0_prose_greedy | 768 / 1251 | 2.01 | 89.8% | 9.8% | 0.0% |
| gen_mtp0_copy_greedy | 1206 / 1311 | 9.91 | 94.7% | 2.1% | 3.1% |

## Ordinary chat

With profiling disabled, both engines displayed the same 16-token reply. Median first DOM delivery went from 7.902 s to 0.173 s. Median completion went from 13.234 s to 0.444 s (29.81×). [Matched runs and output](ordinary-chat-comparison.json)

Chrome measured the first painted answer text at 7835 ms on the starting engine and 178 ms on the candidate. This measurement used the headless browser compositor. [Text paint timings and bounds](text-paint-comparison.json)

With the Mac display unlocked, foreground Chrome presented the first answer text in 7229.8 ms on the starting engine and 178.4 ms on the candidate (40.53×). The identical reply finished in 12.232 s and 0.410 s respectively. [Foreground chat samples](foreground-comparison.json)

## GPU profile

In the separate 128-position prefill trace, matrix projections took 466.7 ms, the ordered DeltaNet gate took 122.7 ms and the recurrent state update took 71.4 ms. The worker spent 32.7 ms preparing embeddings and 2.7 ms encoding and submitting commands. 2 submissions returned 4 bytes. [GPU timestamps and traffic](stage-profile.json)
