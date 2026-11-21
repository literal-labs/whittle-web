# Whittle on the archived iPhone checkpoint

Chrome/158.0.8127.36 on ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Version 26.7.2 (Build 25G332)) ran resident-mtp-rms-kv-confidence. The archive used iPhone 17 Pro Max with the Apple A19 Pro GPU on iOS 26.5.2. Both loaded `10983aac71a78452dae9380f161e6a3a9adb54a9d2afc9aece42ede6d2a09331`.

Chrome medians use three timed runs after a separate warm-up, with fresh conversation state each time. The iPhone columns give the archived native decode measurements. Both follow the archive’s greedy 512-token-or-EOS limit.

| Prompt | Browser engine TTFT (s) | Browser completion (s) | Browser prompt tok/s | Browser decode tok/s, three runs | iPhone no draft | iPhone MTP 1 | iPhone MTP 2 | Same output as iPhone no draft |
|---|---:|---:|---:|---|---:|---:|---:|---|
| code | 0.284 | 9.970 | 147.99 | 52.38, 52.87, 53.00 | 26.77 | 40.32 | 46.32 | Differs |
| arith | 0.397 | 9.105 | 153.69 | 58.87, 58.83, 58.92 | 26.45 | 42.40 | 51.69 | Differs |
| prose | 0.200 | 11.412 | 125.00 | 45.56, 45.72, 45.80 | 26.50 | 36.65 | 40.03 | Differs |
| copy | 2.951 | 7.336 | 164.36 | 102.14, 102.11, 100.35 | 27.29 | 42.57 | 52.08 | Yes |

Chrome delivered 5,949 timed output tokens at **58.30 tok/s** weighted. The iPhone archived 26.73 / 40.27 / 46.84 tok/s weighted for no draft, MTP 1 and MTP 2 respectively.

The independent compact CPU reproduced the browser inputs, tokens and termination on 16 of 16 samples including warm-ups. The iPhone output column compares archived text and token count.

[Browser samples](compact-m2-pro-generation-warm.json) · [Independent token audit](compact-native-audit.json)
