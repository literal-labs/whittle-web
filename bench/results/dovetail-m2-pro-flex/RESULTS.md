# Whittle browser benchmark

Chrome/158.0.8127.36 · ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Version 26.7.2 (Build 25G332)) · dovetail-4-tok03500.2M.whittlebin.

Each cell shows the starting engine followed by resident-mtp-flex. Values are medians of three measured runs after one excluded warm-up. Raw reports include each sample, minimum and maximum, token IDs, source hashes and hardware.

Completed 13 of 15 starting-engine workloads. The candidate delivered 5,949 generation tokens at 54.03 tok/s, weighted by token count. The target accepted 4,086 of 6,042 proposed tokens.

Cold checkpoint load took 2.94 s and the first-use smoke check took 0.36 s. The runtime reported 2.13 GiB of owned GPU buffers after loading and up to 2.64 GiB during workloads. The driver’s physical footprint was unavailable.

| Workload | First visible (s) | Engine TTFT (s) | Complete (s) | Prompt tok/s | Decode tok/s | Completion speedup | Candidate native parity |
|---|---:|---:|---:|---:|---:|---:|---|
| [counting](reference-counting.json) | — / — | 7.74 / 0.17 | 12.76 / 0.44 | 3.10 / 143.63 | 3.19 / 59.52 | 29.18× | pass |
| [gen_mtp0_code_greedy](reference-gen_mtp0_code_greedy.json) | — / — | 13.70 / 0.29 | 206.98 / 10.73 | 3.07 / 143.39 | 2.65 / 49.02 | Output differs | pass |
| [parity_short_mtp0](reference-parity_short_mtp0.json) | — / — | 7.55 / 0.18 | 24.51 / 1.38 | 3.05 / 130.24 | 3.01 / 42.43 | 17.78× | pass |
| [tg128](reference-tg128.json) | — / — | — / — | 43.44 / 4.56 | — / — | 2.95 / 28.08 | 9.52× | pass |
| [gen_mtp0_arith_greedy](reference-gen_mtp0_arith_greedy.json) | — / — | 20.04 / 0.39 | 214.18 / 9.30 | 3.04 / 154.82 | 2.64 / 57.52 | 23.03× | pass |
| [pp512](reference-pp512.json) | — / — | 185.53 / 3.17 | 185.54 / 3.17 | 2.76 / 161.55 | — / — | 58.52× | pass |
| [gen_mtp0_prose_greedy](reference-gen_mtp0_prose_greedy.json) | — / — | 8.12 / 0.20 | 199.86 / 12.98 | 3.08 / 125.44 | 2.67 / 40.09 | Output differs | pass |
| [parity_think_mtp0](reference-parity_think_mtp0.json) | — / — | 19.94 / 0.40 | 111.96 / 4.79 | 3.06 / 152.92 | 2.78 / 58.40 | 23.40× | pass |
| [ttft128](reference-ttft128.json) | — / — | 42.50 / 0.77 | 42.50 / 0.77 | 3.01 / 166.02 | — / — | 55.02× | pass |
| [gen_mtp0_copy_greedy](reference-gen_mtp0_copy_greedy.json) | — / — | 173.81 / 2.99 | 370.06 / 7.54 | 2.79 / 162.16 | 2.28 / 97.33 | 49.06× | pass |
| [ttft512](reference-ttft512.json) | — / — | 185.14 / 3.12 | 185.15 / 3.13 | 2.77 / 163.96 | — / — | 59.22× | pass |
| [parity_long_mtp0](reference-parity_long_mtp0.json) | — / — | 1656.61 / 20.34 | 1759.50 / 23.64 | 1.80 / 146.98 | 1.24 / 38.91 | 74.43× | pass |
| [ttft1024](reference-ttft1024.json) | — / — | 408.95 / 6.44 | 408.96 / 6.44 | 2.50 / 159.00 | — / — | 63.48× | pass |
| ttft4096 | — / — | — / 29.83 | — / 29.84 | — / 137.30 | — / — | Pending | pass |
| depth4096 | — / — | — / 29.87 | — / 36.62 | — / 137.15 | — / 18.97 | Pending | pass |

A dash indicates an unavailable metric. Headless and screen-locked runs have no physical first-frame observation. Decode throughput uses the archived token-count convention. Speedups require identical deterministic outputs.

[Candidate samples](candidate.json) · [CSV](candidate.csv) · [Comparison data](comparison.json) · [Frozen sources](campaign.json)
