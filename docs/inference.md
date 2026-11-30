# How inference runs

Whittle runs the whole model in a browser worker. The heavy maths happens in WebGPU compute shaders, and the worker handles tokenising, sampling and the tools. This guide explains how the model is loaded, how each runtime evaluates it, how tokens are sampled and how to check the GPU path against the native engine.

## Loading the model

The model is a single `.whittlebin` file. The loader reads its directory of tensors and checks their shapes. Each ternary weight matrix is stored as two packed bit masks, one for the +1 weights and one for the -1 weights, plus a level for each group of inputs and a scale for each row. The loader uploads the masks in tiles of at most 32 MiB per buffer. The packed projections need about 1.94 GiB of GPU memory, plus scratch buffers, the recurrent state and the KV cache.

The token embedding stays in the file. For each token, the worker rebuilds its row from the ternary masks and scales, and caches up to 1,024 rows (16 MiB).

## The runtimes

The app picks a runtime from what the GPU reports; [Browser support](browser-support.md#which-runtime-it-uses) has the rules.

On an Apple GPU with 32-lane WebGPU subgroups, the whole forward pass stays on the GPU. It applies the 512-wide Hadamard transform, quantises activations to 8 bits, runs the DeltaNet and attention layers, applies the output head and picks greedy tokens there too. It processes up to 64 prompt positions in one pass. To generate faster it drafts tokens two ways, from the model's learned multi-token predictor and from text repeated earlier in the conversation, and the full model checks every draft before any of it is shown. It uses the drafts' confidence and recent acceptance rate to decide how many tokens to check at once. Attention keys are stored in transposed tiles, and normalisation uses an exact subgroup reduction.

Every other GPU uses the compatible runtime, which runs one projection at a time on the GPU and reads each result back. It is slower but needs nothing beyond core WebGPU. Older implementations, including a WebAssembly SIMD path and a tiled GPU path, can still be chosen explicitly for comparison.

## Conversation limits

A conversation can be up to 8,192 tokens. A reply can be up to 4,096 generated tokens, across as many as four tool calls. Thinking has its own budget and leaves room for an answer. Between turns, the worker reuses the tokens it has already evaluated whenever the saved prefix matches the formatted conversation exactly.

## Sampling

Chat samples on the CPU from the model's full logits, in the same order as the native engine: repetition and presence penalties on the tokens generated so far (sparing the prompt's tokens and punctuation), then top-k, temperature, top-p, min-p, and finally a draw from a splitmix64 generator seeded for each reply. `make test` checks the processed distributions and the seeded draws against [whittle-engine](https://github.com/literal-labs/whittle-engine)'s sampler on fixed logits (`bench/fixtures/sampler.json`, recorded with `node tools/native-sampler.mjs`). The same logits and seed give the same token in both.

Drafting only runs when decoding greedily, because accepting a draft that matches the model's own choice is then exact. Sampled replies decode one token per step. Speculative sampling, which accepts a draft with probability min(1, p/q) and otherwise redraws from the remainder, would bring drafting to sampled replies too.

## Check the GPU path

Open the app with `?verify=whittle-9b` and load the release model. After loading, the worker starts from token ID 1, generates four greedy tokens and compares them with the native engine's output, `220, 16, 13, 220`. It shows the IDs and resets the session before chat opens. This check runs the same loader, kernels, readbacks and forward pass as chat. The benchmark command line picks the right check from the model's SHA-256.

To produce the reference yourself, build [whittle-engine](https://github.com/literal-labs/whittle-engine) and run its CPU path:

```sh
path/to/whittle-engine/tg_cli ~/models/whittle/whittle-9b-WTG2_0.whittlebin \
  --ctx 16 --ids 1 -n 4 --greedy-ids --threads 4
```

## Where the code came from

The browser decoder adapts Whittle's native CPU forward pass to a JavaScript worker with WebGPU projections. The source is in [`src/runtime/`](../src/runtime/) and [`kernels/`](../kernels/).
