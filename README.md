# Whittle WebGPU chat

Whittle runs a Qwen3.5 9B ternary language model in a browser worker on WebGPU. Chat, generated reasoning and tool arguments stay on the device. The interface loads its fonts, artwork and code from the static site.

To check this yourself, load the model, keep the tab open, disconnect and ask a new question. The calculator also works on its first use offline. **Try it offline** on the landing page and **Verify privacy** above chat open the same guide, including instructions for watching the browser's Network panel during a reply. [Open the privacy guide](http://localhost:8765/#privacy)

## Run locally

```sh
python3 tools/serve.py --port 8765
```

Open [Whittle on localhost](http://localhost:8765/). **Download model** streams the 2.47 GB Whittle 9B checkpoint from the local server, verifies its SHA-256 in a worker and saves it in browser storage. Later visits offer **Open saved model**. **Choose local file** also accepts the dense Dovetail benchmark checkpoint when available. The default download uses `~/whittle-bench/models/whittle-9b.whittlebin`. Pass `--model PATH` to serve that release file from another location.

The animated low-bit carving responds to pointer and keyboard input, download progress and GPU loading. It becomes a small live mark in chat and respects reduced-motion preferences. Chat appears when the engine is ready. Enter sends and Shift-Enter adds a line. **Stop** interrupts a turn. **New chat** clears the conversation and keeps the loaded model. **Model details** shows the selected engine and checkpoint.

**Thinking** enables the checkpoint’s reasoning template. **Local tools** lets the model call a calculator, clock, word counter or local document search and consume its result. **Show details** reveals thinking and lets you expand each tool entry to inspect its arguments and result. A compact entry stays in the transcript when details are hidden. Each entry identifies an automatic lookup or a model-requested call. Replies that used no tools say so. **Try the calculator** exercises the complete loop. The calculator follows the C HTTP server’s arithmetic syntax and Qwen function-call format. Attach a PDF with selectable text, a Word DOCX, an OpenDocument Text file or a UTF-8 text document to enable local reading and search. With Local tools on, each message first runs a disclosed file read. Short guides supply numbered text in order; larger documents supply bounded relevant passages. An additional literal search is available to the model. Removing a file excludes it from future reads. Earlier replies retain their original evidence in this tab. New chat clears that history. Every offered tool works offline. The tools and thinking switches start off for the fast direct chat path.

**Chat settings** applies an editable native-system-prompt adaptation and expands `{date}` on the device. Fast is the browser default and uses greedy decoding. Balanced, Precise, Creative and Code use the C server’s phase-specific temperature, top-k, top-p, min-p, presence and repetition settings. Adjust the thinking budget, reply cap or either phase’s sampling parameters. Changes last for the current tab. Benchmarks retain their original greedy template and token limits.

**Search a local file** opens bundled field notes and asks the real model to search them. Click the attached filename to preview the source, and expanding **File read** shows the numbered text read on this device. **Attach files** lets you choose documents from your device. The [recorded thinking](http://localhost:8765/tools/design-preview.html#thinking) and [file example](http://localhost:8765/tools/design-preview.html#file) open without loading the checkpoint.

For static HTTPS hosting, place the release checkpoint at `checkpoints/whittle-9b.whittlebin` or configure its URL in [checkpoint.mjs](checkpoint.mjs). A different origin must allow CORS reads. The local server serves application files and one explicit checkpoint. The macOS, iOS and Whittle release links open local placeholders until their publication URLs are available.

To check the release download, native smoke test, model-driven tools, thinking and activity controls in one fresh Chrome profile:

```sh
node tools/benchmark.mjs --model ~/whittle-bench/models/whittle-9b.whittlebin --download --interactive --headless --out bench/results/local-interactive.json
```

The [onboarding design playback](http://localhost:8765/tools/design-preview.html#download) uses a simulated transfer and a recorded model answer. The landing tensor folds 256 genuine signs into a 16 × 4 × 4 wooden block. The shaving becomes the [transparent W mark](assets/whittle-mark.png) and continues drawing as it moves into the chat header.

## Private document workspace

Choose **Try a question with two files** to attach an itinerary and fare table. Press **Send** to ask the suggested question. Click a citation to see the exact departure or fare. With files attached, Whittle reads them first. A saved Wikipedia edition is available for follow-up lookups, and direct topic questions can retrieve a matching article automatically. Self-contained requests go straight to chat. To request an article lookup explicitly, say “use Wikipedia”. The example works offline after the model loads. [Try the file example](http://localhost:8765/#challenge)

Drop an invoice, a timetable or meeting notes into chat to see two questions drawn from the file. Pick one to ask it, or write your own. Whittle builds the suggestions in the browser from the document’s labels, rows and text. Your draft takes precedence. A citation opens the highlighted passage. If you replace a file and ask what changed, an earlier-version citation opens the earlier copy.

Attach or drop up to eight of your own files. A filename or citation opens a single preview. **File options** lets you replace or remove an attachment. Earlier citations keep the version used for that reply. **Options** beneath the composer contains Wikipedia, thinking, local tools and chat settings.

A request to use a disabled calculator or clock stays in the composer with the Local tools control open. An unrelated attachment can stay in the chat while you work through a puzzle or ask about an encyclopedia topic.

The experimental editor is available with `?documentEditor=1` under **File options** for supported text and rectangular tables. Its ProseMirror bundle and build inputs are local (run `npm ci && npm run build` in `tools/document-editor`, then `node tools/update-offline.mjs` from the repository root).

Click the wooden W to look inside the latest reply, or choose **Inspect reply** beneath an earlier answer. The inspector shows prompt tokens actually evaluated, the observed time to visible answer text and the engine’s real draft decisions. Chrome paint timing is preferred. A visible animation-frame estimate is identified when available. Replies that use direct sampling can replay their initial streamed text instead.

To run functional checks offline, use the following command with Node 22+, Chrome with hardware WebGPU, the local 9B checkpoint and both shipped ZIMs. The runner starts its own origin, closes it before chat, and writes reports and screenshots to the chosen output directory.

```sh
node tools/check-offline-workspace.mjs --saved-model --out /tmp/whittle-offline-check
node tools/check-offline-workspace.mjs --checks starters,matrix --out /tmp/whittle-example-check
```

### Release gate

Run `make check` on the finished build. It exercises the complete 192-case matrix on real, offline Chrome alongside the starter, drop-to-citation and multi-turn journeys. A passing run atomically updates the versioned [release report](bench/results/private-workspace/example-matrix.json). `make verify-gate` checks that report against the current app and test sources. Focused diagnostic runs leave the passing report alone. Both commands use the local project environment.

## Execution

* The loader reads the WHITLBIN v1 directory and requires the Dovetail tensor shapes. It uploads the trunk and output head's packed positive/negative masks and group levels in tiles of at most 32 MiB per mask buffer. About 1.94 GiB of packed projection data is needed, plus GPU/driver overhead, worker memory, scratch buffers, recurrent state and KV cache. Have several GiB free. Adapter allocation can fail even when its per-buffer limits are adequate.
* The embedding stays in the checkpoint. The dense layout reads one 8 KiB BF16 row per token. The compact layout reconstructs that row from ternary masks and scales. The GPU-resident engine applies the signed 512-wide Hadamard transform, activation quantization and BF16 rounding, runs DeltaNet and attention, applies the vocabulary correction plane and selects greedy tokens. Its worker caches up to 1,024 immutable embedding rows (16 MiB).
* The engine caps conversations at 8,192 context tokens. The default reply cap is 4,096 generated tokens across up to four local tool calls. Thinking has a separate budget and reserves space for an answer. The worker reuses evaluated tokens across turns when the entire saved prefix matches the formatted conversation. Its tokenizer and no-thinking chat template are model-specific.
* On a compatible Apple adapter with 32-lane subgroups, both checkpoints process up to 64 prompt positions together, including a final variable-length block. They draft from the learned multi-token predictor and repeated suffixes in the live conversation. The target checks every proposal and rolls back rejected tokens. The default uses the draft logit margin and acceptance history to choose verification width, stores attention keys in transposed tiles and uses an exact subgroup reduction for normalization. Other adapters use the projection-by-projection reference path. The reference, WASM SIMD, tiled GPU and earlier subgroup implementations can all be selected explicitly.

## Check the GPU path

Open http://localhost:8765/?verify=dovetail-4 and select the Dovetail-4 file. After loading the model the worker starts from token ID 1 and compares four greedy output IDs with the native reference `513, 279, 4252, 10926`. It displays the IDs and resets the session before enabling chat. For the archived compact file use `?verify=whittle-9b` (native CPU IDs `513, 279, 1132, 5981`). The CLI selects the smoke check by SHA-256. For the Dovetail-2 file use `?verify=dovetail-2` (reference `513, 279, 1379, 4047`). This check exercises the same file loader, WGSL kernel, readback and forward path as chat.

For native comparisons use an engine revision accepting Dovetail's dense BF16 embedding layout. The reference command on this machine was:

```sh
WHITTLE_DELTANET_SNAP_CAP=0 ~/dev/llm-engine/tg_cli \
  ~/models/dovetail-4-tok03500.2M.whittlebin --ctx 16 --ids 1 -n 4 --greedy-ids --threads 4
```

## Reproduce the benchmarks

The M2 Pro scorecard contains the original and optimized timings, individual generation runs and native parity for all 15 workloads. Each completed starting-engine comparison links to its raw samples. [M2 Pro results](bench/results/dovetail-m2-pro-release/RESULTS.md) · [Alternating implementation comparison](bench/results/dovetail-m2-pro-policy/comparison.json)

A separate comparison runs the archive's compact checkpoint on the Mac and lists the original iPhone 17 Pro Max measurements for those weights. It reports native CPU parity and archived iPhone output agreement for each generation prompt. [Same-checkpoint iPhone comparison](bench/results/compact-m2-pro-results.md)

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

The results distinguish first visible foreground frame, engine first token, end-to-end completion and engine throughput. Occluded first-frame observations are unavailable. Archived generation rates use the native count convention, including the first selected token and EOS. The stream metric uses the intervals between delivered tokens. The original counting baseline and the engineering log retain their historical measurement definitions. [Baseline](baseline-dovetail-4.json) · [Engineering log](PERFORMANCE_LOG.md)

For a compositor measurement in ordinary chat, add `--qa --paint`. This marks only the answer text, records its intersecting rectangle and captures the first presentation timestamp Chrome provides. Headless reports retain browser text paint separately from physical foreground timing. [Matched ordinary-chat paints](bench/results/dovetail-m2-pro-release/text-paint-comparison.json) · [W3C paint timing](https://www.w3.org/TR/paint-timing/)

For the full before/after campaign, the following command freezes the demo and runner, runs the candidate in one fresh profile, then measures each reference workload in its own fresh profile. It writes a Markdown comparison, JSON, CSV and the frozen sources. Repeating the command resumes at the first unfinished report. Headless Chrome uses the real GPU and records throughput and engine TTFT. Omit `--headless` with the screen unlocked for foreground-frame timing. The optional native-engine path builds an independent CPU oracle for all synthetic output IDs outside the timed runs.

```sh
node tools/campaign.mjs --model ~/models/dovetail-4-tok03500.2M.whittlebin --candidate auto --headless --diagnostics --native-engine ~/dev/llm-engine --out bench/results/local-dovetail-run
```

Use a new output directory when benchmarking a different build. Add `--candidate-only` to record a challenger. To compare it against a previous starting-engine campaign, repeat the challenger command with `--reference-directory PATH` in place of `--candidate-only`. Add `--follow` to publish each comparison as the starting-engine runs finish. The runner checks the checkpoint, browser, GPU, workload, timing settings and generated tokens before reporting a speedup.

The `--diagnostics` option also runs ordinary chat and an instrumented first-text-paint check on both engines, then samples the selected engine's GPU stages. Each diagnostic runs in its own Chrome profile after the candidate throughput measurements. These samples appear in the same scorecard.

For a close comparison of two engines, `tools/interleave.mjs` runs the four generation prompts in alternating engine order. Supply `--a ENGINE --b ENGINE --model CHECKPOINT --out DIRECTORY --headless`. The result includes all 24 timed replies, per-prompt medians and the token-weighted decode rates.

## Source layout

`projection.mjs` contains activation coding and the WGSL dot kernel. `model.mjs` reads and validates the file, uploads weights and reads embeddings. `forward.mjs` implements the hybrid decoder. `tokenizer.mjs` reads the embedded BPE tables. `worker.mjs` owns the session and generation loop. To restyle the chat, edit `index.html` and `style.css`; the logo and Jan font are from the Literal Labs research demos.

The decoder adapts the native Whittle CPU forward path to a JavaScript worker and a WebGPU projection kernel. See `LICENSE` and `NOTICE` for the upstream engine notices. Demo branding assets come from `pipeline/research/bold/web/public` in literal-lib.

## Device check, documents and offline reopening

**Check my device** inspects WebGPU, adapter information, subgroup width and estimated browser storage before fetching weights. Its prediction is for the downloadable Whittle 9B release. The model loader uses the same selection rules and reports the actual engine in **Model details**. [Open the device check](http://localhost:8765/#device)

The landing sculpture follows the mouse across the page. Where supported, a dedicated OffscreenCanvas worker draws independently during model loading. The compact W sweeps a highlight while reading a document, wraps around an invisible horizontal cylinder and rolls while thinking and carries a short, even ripple while writing. The adjacent label follows the actual inference events. [Thinking loop](http://localhost:8765/tools/design-preview.html#thinking) · [Writing loop](http://localhost:8765/tools/design-preview.html#writing) · [All four states](http://localhost:8765/tools/design-preview.html#activity) Pause animation and the operating system’s reduced-motion setting keep the label usable with a stationary mark.

The picker reads selectable-text PDF, DOCX body text, OpenDocument Text and UTF-8 text formats (including Markdown, JSON, CSV and TSV). Parsing uses locally hosted PDF.js and fflate. Word and ODT extraction reads the main document, including paragraphs in tables. PDF extraction includes page markers. Image-only scans need OCR beforehand. Structured documents can be up to 16 MiB, with a 4 MiB limit on extracted UTF-8 text. A failed replacement leaves the previous attachment available.

Once **App and model saved** appears, close Whittle, disconnect and reopen the same address in the same browser profile. The versioned app lives in Cache Storage and the verified release checkpoint lives separately in OPFS. A file chosen from disk can also be selected again offline. In **Model details → Change model**, **Remove saved model** deletes Whittle’s downloaded checkpoint and receipt. Storage eviction, clearing site data or changing browser profiles can require another download. After editing shipped assets run `node tools/update-offline.mjs`; `node tools/update-offline.mjs --check` verifies the manifest.

## Offline Wikipedia

Open **Offline Wikipedia** on the landing page or in chat. Download either English mini edition or choose the matching local ZIM. The library verifies Kiwix’s SHA-256 before marking a pack saved. **Physics** (October 2026) is 53,103,685 bytes and contains 88,753 articles. **Top articles** (September 2026) is 296,858,160 bytes and contains 703,608. Mini editions generally contain introductions and infoboxes. [Open the library](http://localhost:8765/#wikipedia) · [Kiwix editions](https://get.kiwix.org/en/faq/)

Library search works without model weights. From chat, choose **Ask Wikipedia**, then **Download & use** on an edition. The download enables local search. Choose its sample question or return to the composer to write your own. The Wikipedia button under **Options** shows the active editions and reopens the library. Switch off an edition or disable **Local tools** to pause retrieval. Topic questions can fetch a matching article before generation. Other messages go straight to the model, which can request a lookup. The transcript records each search. The model receives the numbered passages and can request another search. If an edition cannot be read, the question stays in the composer for retry. The article buttons open a plain-text reading view from browser storage. Each gives the edition, credit and original Wikipedia link. A model can misinterpret a passage. Open its cited article to check the answer.

The app serves the pinned ZIMs as static files from `knowledge/` only on explicit download. Keep this directory when hosting the demo. The service worker caches the local reader alongside the app. Packs live independently in OPFS and can be removed individually from the library. The reader runs in a dedicated worker; it reads the selected archive from disk. [Physics publisher checksum](https://download.kiwix.org/zim/wikipedia/wikipedia_en_physics_mini_2026-10.zim.meta4) · [Top articles publisher checksum](https://download.kiwix.org/zim/wikipedia/wikipedia_en_top_mini_2026-09.zim.meta4) · [Reader sources](knowledge/reader/openzim-source.tar.gz)

## Streaming Markdown

Whittle formats replies and visible thinking as tokens arrive. The Markdown lexer runs locally. The view retains unchanged DOM nodes while lists, emphasis, links, tables and fenced code develop. Model-authored HTML appears as text and image descriptions stay local. The browser regression in `tools/check-markdown.mjs` exercises split delimiters, incomplete fences, node identity and inert remote images.
