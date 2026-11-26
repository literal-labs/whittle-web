# Running the model

## Execution

* The loader reads the WHITLBIN v1 directory and requires the Dovetail tensor shapes. It uploads the trunk and output head's packed positive/negative masks and group levels in tiles of at most 32 MiB per mask buffer. About 1.94 GiB of packed projection data is needed, plus GPU/driver overhead, worker memory, scratch buffers, recurrent state and KV cache. Have several GiB free. Adapter allocation can fail even when its per-buffer limits are adequate.
* The embedding stays in the checkpoint. The dense layout reads one 8 KiB BF16 row per token. The compact layout reconstructs that row from ternary masks and scales. The GPU-resident engine applies the signed 512-wide Hadamard transform, activation quantization and BF16 rounding, runs DeltaNet and attention, applies the vocabulary correction plane and selects greedy tokens. Its worker caches up to 1,024 immutable embedding rows (16 MiB).
* The engine caps conversations at 8,192 context tokens. The default reply cap is 4,096 generated tokens across up to four local tool calls. Thinking has a separate budget and reserves space for an answer. The worker reuses evaluated tokens across turns when the entire saved prefix matches the formatted conversation. Its tokenizer and no-thinking chat template are model-specific.
* On a compatible Apple adapter with 32-lane subgroups, both checkpoints process up to 64 prompt positions together, including a final variable-length block. They draft from the learned multi-token predictor and repeated suffixes in the live conversation. The target checks every proposal and rolls back rejected tokens. The default uses the draft logit margin and acceptance history to choose verification width, stores attention keys in transposed tiles and uses an exact subgroup reduction for normalization. Other adapters use the projection-by-projection reference path. The reference, WASM SIMD, tiled GPU and earlier subgroup implementations can all be selected explicitly.

## Check the GPU path

Open http://localhost:8765/?verify=dovetail-4 and select the Dovetail-4 file. After loading the model the worker starts from token ID 1 and compares four greedy output IDs with the native reference `513, 279, 4252, 10926`. It displays the IDs and resets the session before enabling chat. For the release file use `?verify=whittle-9b` (native CPU IDs `220, 16, 13, 220`); for the first release file, `?verify=whittle-9b-10983aac` (`513, 279, 1132, 5981`). The CLI selects the smoke check by SHA-256. For the Dovetail-2 file use `?verify=dovetail-2` (reference `513, 279, 1379, 4047`). This check exercises the same file loader, WGSL kernel, readback and forward path as chat.

For native comparisons use an engine revision accepting Dovetail's dense BF16 embedding layout. The reference command on this machine was:

```sh
WHITTLE_DELTANET_SNAP_CAP=0 ~/dev/llm-engine/tg_cli \
  ~/models/dovetail-4-tok03500.2M.whittlebin --ctx 16 --ids 1 -n 4 --greedy-ids --threads 4
```

## Sampling

Chat samples on the CPU from the target's full logits, in the engine's order: repetition and presence penalties on the tokens generated so far (sparing the prompt's tokens and punctuation), top-k, temperature, the smallest top-p prefix, min-p, then a draw from splitmix64 seeded per reply. `make test` checks the processed distributions and the seeded draws against whittle-engine's own sampler on fixed logits (`bench/fixtures/sampler.json`, recorded by `node tools/native-sampler.mjs`), so the same logits and seed give the same token in both.

Target-verified drafts (MTP and suffix proposals) run only when decoding greedily, where accepting a draft equal to the target's choice is exact. Sampled replies decode one token per step. Speculative sampling, which accepts a draft with probability min(1, p/q) and redraws from the residual otherwise, would bring drafts back to sampled replies.

## Implementation provenance

The browser decoder adapts Whittle's native CPU forward pass to a JavaScript worker and WebGPU projections. The Jan font and Literal Labs artwork came from the research demo assets in `pipeline/research/bold/web/public` in literal-lib. [Project license](../LICENSE) · [Upstream notices](../NOTICE)
