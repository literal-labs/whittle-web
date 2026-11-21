# Whittle browser benchmark

Chrome/158.0.8127.36 · ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Version 26.7.2 (Build 25G332)) · dovetail-4-tok03500.2M.whittlebin.

Each cell shows the starting engine followed by resident-mtp-rms-kv-confidence. Values are medians of three measured runs after one excluded warm-up. Raw reports include each sample, minimum and maximum, token IDs, source hashes and hardware.

Completed 13 of 15 starting-engine workloads. The candidate delivered 5,949 generation tokens at 58.46 tok/s, weighted by token count. The target accepted 4,008 of 5,454 proposed tokens.

Loading in a fresh Chrome profile took 2.95 s and the first-use smoke check took 0.30 s. The runtime reported 2.13 GiB of owned GPU buffers after loading and up to 2.64 GiB during workloads. The runner read the file for SHA-256 before launch. OS file cache state and the driver’s physical footprint were unavailable.

| Workload | First visible (s) | Engine TTFT (s) | Complete (s) | Prompt tok/s | Decode tok/s | P95 token gap (ms) | Completion speedup | Candidate native parity |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| [counting](reference-counting.json) | — / — | 7.74 / 0.16 | 12.76 / 0.43 | 3.10 / 145.81 | 3.19 / 59.84 | 348.40 / 63.70 | 29.39× | pass |
| [gen_mtp0_code_greedy](reference-gen_mtp0_code_greedy.json) | — / — | 13.70 / 0.28 | 206.98 / 10.16 | 3.07 / 147.84 | 2.65 / 51.86 | 415.40 / 55.70 | Differs at token 51 | pass |
| [parity_short_mtp0](reference-parity_short_mtp0.json) | — / — | 7.55 / 0.17 | 24.51 / 1.30 | 3.05 / 134.50 | 3.01 / 45.35 | 354.20 / 53.00 | 18.89× | pass |
| [tg128](reference-tg128.json) | — / — | — / — | 43.44 / 4.27 | — / — | 2.95 / 29.98 | — / — | 10.17× | pass |
| [gen_mtp0_arith_greedy](reference-gen_mtp0_arith_greedy.json) | — / — | 20.04 / 0.40 | 214.18 / 8.81 | 3.04 / 153.04 | 2.64 / 60.83 | 417.10 / 56.30 | 24.31× | pass |
| [pp512](reference-pp512.json) | — / — | 185.53 / 3.06 | 185.54 / 3.06 | 2.76 / 167.38 | — / — | — / — | 60.63× | pass |
| [gen_mtp0_prose_greedy](reference-gen_mtp0_prose_greedy.json) | — / — | 8.12 / 0.20 | 199.86 / 11.44 | 3.08 / 125.82 | 2.67 / 45.55 | 412.60 / 54.20 | Differs at token 132 | pass |
| [parity_think_mtp0](reference-parity_think_mtp0.json) | — / — | 19.94 / 0.40 | 111.96 / 4.60 | 3.06 / 151.78 | 2.78 / 61.00 | 382.60 / 56.70 | 24.34× | pass |
| [ttft128](reference-ttft128.json) | — / — | 42.50 / 0.77 | 42.50 / 0.77 | 3.01 / 166.86 | — / — | — / — | 55.32× | pass |
| [gen_mtp0_copy_greedy](reference-gen_mtp0_copy_greedy.json) | — / — | 173.81 / 2.95 | 370.06 / 7.35 | 2.79 / 164.51 | 2.28 / 101.65 | 474.40 / 122.90 | 50.38× | pass |
| [ttft512](reference-ttft512.json) | — / — | 185.14 / 3.07 | 185.15 / 3.07 | 2.77 / 166.67 | — / — | — / — | 60.24× | pass |
| [parity_long_mtp0](reference-parity_long_mtp0.json) | — / — | 1656.61 / 19.33 | 1759.50 / 22.51 | 1.80 / 154.60 | 1.24 / 40.44 | 829.70 / 68.20 | 78.17× | pass |
| [ttft1024](reference-ttft1024.json) | — / — | 408.95 / 6.27 | 408.96 / 6.27 | 2.50 / 163.41 | — / — | — / — | 65.24× | pass |
| ttft4096 | — / — | — / 28.23 | — / 28.23 | — / 145.11 | — / — | — / — | Pending | pass |
| depth4096 | — / — | — / 28.20 | — / 34.63 | — / 145.23 | — / 19.95 | — / — | Pending | pass |

A dash indicates an unavailable metric. Headless and screen-locked runs have no physical first-frame observation. Decode throughput uses the archived token-count convention. Speedups require identical deterministic outputs. Token difference indices start at zero.

[Candidate samples](candidate.json) · [CSV](candidate.csv) · [Comparison data](comparison.json) · [Frozen sources](campaign.json)

[Native parity by workload](native-parity.json) · [Native synthetic tokens](source/bench/fixtures/dovetail-synthetic.json)

[Mac power and thermal observations](host-observations.jsonl)

Across 13 fresh starting-engine profiles, median cold load took 2.10 s and first-use verification took 1.67 s.

## Individual generation runs

Each cell lists the three timed decode rates in run order, in tokens/s. The token counts include EOS when present.

| Prompt | Candidate output tokens per run | Starting engine | Candidate |
|---|---:|---:|---:|
| gen_mtp0_code_greedy | 512, 512, 512 | 2.69, 2.64, 2.65 | 51.86, 51.86, 52.10 |
| gen_mtp0_arith_greedy | 512, 512, 512 | 2.64, 2.64, 2.63 | 60.83, 61.12, 60.60 |
| gen_mtp0_prose_greedy | 512, 512, 512 | 2.67, 2.67, 2.67 | 45.55, 45.59, 45.33 |
| gen_mtp0_copy_greedy | 447, 447, 447 | 2.27, 2.28, 2.28 | 101.65, 102.78, 101.00 |

## Where decode time went

These totals cover the three timed replies per prompt. Verification time includes waiting for the target GPU result. A draft contributes to delivered throughput only after the target accepts it.

| Prompt | Accepted / proposed | Positions committed per target verification | Decode time in target verification | Decode time drafting | Decode time replaying |
|---|---:|---:|---:|---:|---:|
| gen_mtp0_code_greedy | 945 / 1434 | 2.62 | 88.1% | 11.0% | 0.5% |
| gen_mtp0_arith_greedy | 1089 / 1458 | 3.47 | 86.3% | 12.1% | 1.1% |
| gen_mtp0_prose_greedy | 768 / 1251 | 2.01 | 89.7% | 9.9% | 0.0% |
| gen_mtp0_copy_greedy | 1206 / 1311 | 9.91 | 94.7% | 2.1% | 3.1% |

## Ordinary chat

With profiling disabled, both engines displayed the same 16-token reply. Median first DOM delivery went from 7.896 s to 0.176 s. Median completion went from 13.255 s to 0.454 s (29.18×). [Matched runs and output](ordinary-chat-comparison.json)

Chrome measured the first painted answer text at 7782 ms on the starting engine and 178 ms on the candidate. This measurement used the headless browser compositor. [Text paint timings and bounds](text-paint-comparison.json)

## GPU profile

In the separate 128-position prefill trace, matrix projections took 461.4 ms, the ordered DeltaNet gate took 121.4 ms and the recurrent state update took 71.6 ms. The worker spent 33.0 ms preparing embeddings and 3.0 ms encoding and submitting commands. 2 submissions returned 4 bytes. [GPU timestamps and traffic](stage-profile.json)
