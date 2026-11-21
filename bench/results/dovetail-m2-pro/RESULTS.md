# Whittle browser benchmark

Chrome/158.0.8127.36 · ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Version 26.7.2 (Build 25G332)) · dovetail-4-tok03500.2M.whittlebin.

Each cell shows the starting engine followed by resident-mtp-signed. Values are medians of three measured runs after one excluded warm-up. Raw reports include each sample, minimum and maximum, token IDs, source hashes and hardware.

Completed 13 of 15 starting-engine workloads. The candidate delivered 5,949 generation tokens at 53.98 tok/s, weighted by token count. The target accepted 4,086 of 6,042 proposed tokens.

Loading in a fresh Chrome profile took 2.72 s and the first-use smoke check took 0.30 s. The runtime reported 2.13 GiB of owned GPU buffers after loading and up to 2.64 GiB during workloads. The runner read the file for SHA-256 before launch. OS file cache state and the driver’s physical footprint were unavailable.

| Workload | First visible (s) | Engine TTFT (s) | Complete (s) | Prompt tok/s | Decode tok/s | P95 token gap (ms) | Completion speedup | Candidate native parity |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| [counting](reference-counting.json) | — / — | 7.74 / 0.21 | 12.76 / 0.47 | 3.10 / 112.94 | 3.19 / 62.18 | 348.40 / 66.30 | 26.87× | pass |
| [gen_mtp0_code_greedy](reference-gen_mtp0_code_greedy.json) | — / — | 13.70 / 0.37 | 206.98 / 10.82 | 3.07 / 113.18 | 2.65 / 49.04 | 415.40 / 59.30 | Differs at token 51 | pass |
| [parity_short_mtp0](reference-parity_short_mtp0.json) | — / — | 7.55 / 0.25 | 24.51 / 1.45 | 3.05 / 91.85 | 3.01 / 42.31 | 354.20 / 58.20 | 16.85× | pass |
| [tg128](reference-tg128.json) | — / — | — / — | 43.44 / 4.58 | — / — | 2.95 / 27.97 | — / — | 9.49× | pass |
| [gen_mtp0_arith_greedy](reference-gen_mtp0_arith_greedy.json) | — / — | 20.04 / 0.53 | 214.18 / 9.48 | 3.04 / 114.94 | 2.64 / 57.27 | 417.10 / 59.80 | 22.60× | pass |
| [pp512](reference-pp512.json) | — / — | 185.53 / 3.15 | 185.54 / 3.15 | 2.76 / 162.36 | — / — | — / — | 58.81× | pass |
| [gen_mtp0_prose_greedy](reference-gen_mtp0_prose_greedy.json) | — / — | 8.12 / 0.26 | 199.86 / 12.96 | 3.08 / 96.12 | 2.67 / 40.33 | 412.60 / 59.90 | Differs at token 132 | pass |
| [parity_think_mtp0](reference-parity_think_mtp0.json) | — / — | 19.94 / 0.53 | 111.96 / 4.89 | 3.06 / 115.75 | 2.78 / 58.68 | 382.60 / 58.80 | 22.89× | pass |
| [ttft128](reference-ttft128.json) | — / — | 42.50 / 0.78 | 42.50 / 0.78 | 3.01 / 163.37 | — / — | — / — | 54.15× | pass |
| [gen_mtp0_copy_greedy](reference-gen_mtp0_copy_greedy.json) | — / — | 173.81 / 3.06 | 370.06 / 7.72 | 2.79 / 158.38 | 2.28 / 96.12 | 474.40 / 127.10 | 47.91× | pass |
| [ttft512](reference-ttft512.json) | — / — | 185.14 / 3.11 | 185.15 / 3.11 | 2.77 / 164.50 | — / — | — / — | 59.46× | pass |
| [parity_long_mtp0](reference-parity_long_mtp0.json) | — / — | 1656.61 / 20.43 | 1759.50 / 23.72 | 1.80 / 146.33 | 1.24 / 38.95 | 829.70 / 73.10 | 74.17× | pass |
| [ttft1024](reference-ttft1024.json) | — / — | 408.95 / 6.37 | 408.96 / 6.37 | 2.50 / 160.75 | — / — | — / — | 64.18× | pass |
| ttft4096 | — / — | — / 29.85 | — / 29.85 | — / 137.22 | — / — | — / — | Pending | pass |
| depth4096 | — / — | — / 29.80 | — / 36.62 | — / 137.43 | — / 18.93 | — / — | Pending | pass |

A dash indicates an unavailable metric. Headless and screen-locked runs have no physical first-frame observation. Decode throughput uses the archived token-count convention. Speedups require identical deterministic outputs. Token difference indices start at zero.

[Candidate samples](candidate.json) · [CSV](candidate.csv) · [Comparison data](comparison.json) · [Frozen sources](campaign.json)

[Native parity by workload](native-parity.json) · [Native synthetic tokens](native-synthetic.json)

[Mac power and thermal observations](host-observations.jsonl)

Across 13 fresh starting-engine profiles, median cold load took 2.10 s and first-use verification took 1.67 s.

## Individual generation runs

Each cell lists the three timed decode rates in run order, in tokens/s. The token counts include EOS when present.

| Prompt | Candidate output tokens per run | Starting engine | Candidate |
|---|---:|---:|---:|
| gen_mtp0_code_greedy | 512, 512, 512 | 2.69, 2.64, 2.65 | 48.92, 49.04, 49.05 |
| gen_mtp0_arith_greedy | 512, 512, 512 | 2.64, 2.64, 2.63 | 57.48, 57.21, 57.27 |
| gen_mtp0_prose_greedy | 512, 512, 512 | 2.67, 2.67, 2.67 | 40.20, 40.33, 40.34 |
| gen_mtp0_copy_greedy | 447, 447, 447 | 2.27, 2.28, 2.28 | 95.96, 96.12, 96.32 |

Across 4 generation prompts with completed starting-engine runs, token-weighted decode was 2.56 tok/s on the starting engine and 53.98 tok/s on the candidate. These figures include every generated token from those prompts.

For identical continuations on gen_mtp0_arith_greedy, gen_mtp0_copy_greedy, both engines delivered 2,877 timed tokens. Total reply time improved 34.02×, and token-weighted decode improved 28.75×.

## Where decode time went

These totals cover the three timed replies per prompt. Verification time includes waiting for the target GPU result. A draft contributes to delivered throughput only after the target accepts it.

| Prompt | Accepted / proposed | Positions committed per target verification | Decode time in target verification | Decode time drafting | Decode time replaying |
|---|---:|---:|---:|---:|---:|
| gen_mtp0_code_greedy | 972 / 1551 | 2.73 | 87.6% | 11.9% | 0.5% |
| gen_mtp0_arith_greedy | 1095 / 1479 | 3.52 | 85.9% | 12.7% | 0.9% |
| gen_mtp0_prose_greedy | 810 / 1686 | 2.13 | 87.6% | 12.0% | 0.0% |
| gen_mtp0_copy_greedy | 1209 / 1326 | 10.14 | 92.9% | 3.2% | 3.9% |
