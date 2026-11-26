# Using Whittle

## Chat controls and other launch options

Pass `--model PATH` to serve the release file from a different location. **Choose local file** also accepts the dense Dovetail benchmark checkpoint when available.

The animated low-bit carving responds to pointer and keyboard input, download progress and GPU loading. It becomes a small live mark in chat and respects reduced-motion preferences. Chat appears when the engine is ready. Enter sends and Shift-Enter adds a line. **Stop** interrupts a turn. **New chat** clears the conversation and keeps the loaded model. **Model details** shows the selected engine and checkpoint.

**Thinking** enables the checkpoint’s reasoning template. **Local tools** lets the model call a calculator, clock, word counter or local document search and consume its result. **Show details** reveals thinking and lets you expand each tool entry to inspect its arguments and result. A compact entry stays in the transcript when details are hidden. Each entry identifies an automatic lookup or a model-requested call. Replies that used no tools say so. **Try the calculator** exercises the complete loop. The calculator follows the C HTTP server’s arithmetic syntax and Qwen function-call format. Attach a PDF with selectable text, a Word DOCX, an OpenDocument Text file or a UTF-8 text document to enable local reading and search. With Local tools on, each message first runs a disclosed file read. Short guides supply numbered text in order; larger documents supply bounded relevant passages. An additional literal search is available to the model. Removing a file excludes it from future reads. Earlier replies retain their original evidence in this tab. New chat clears that history. Every offered tool works offline. The tools and thinking switches start off for the fast direct chat path.

**Chat settings** applies an editable native-system-prompt adaptation and expands `{date}` on the device. Fast is the browser default. It takes the most likely token, with the accelerated draft decoder, and ends a reply that starts repeating its last block (dropping the copy) or a line of reasoning that starts repeating itself (the answer then follows, as at the thinking budget). Its answers are repeatable, and they are the ones the release checks hold to exact facts and citations: on those checks, sampling paraphrased times and amounts and got short reasoning questions wrong on about one sampled reply in eleven. Model card samples as the model card recommends, one set for the whole turn: with thinking on, temperature 1.0, top-p 0.95, top-k 20, min-p 0 and presence penalty 1.5; with it off, temperature 0.7 and top-p 0.8 with the rest the same. A reply that quotes files, tools or Wikipedia still takes the most likely token. Balanced, Precise, Creative and Code use the C server’s phase-specific temperature, top-k, top-p, min-p, presence and repetition settings. Each sampled reply draws from its own random seed. Open the page with `?seed=N` to make replies repeatable: reply *i* then uses seed N + *i*. Adjust the thinking budget, reply cap or either phase’s sampling parameters. Changes last for the current tab. Benchmarks retain their original greedy template and token limits.

**Search a local file** opens bundled field notes and asks the real model to search them. Click the attached filename to preview the source, and expanding **File read** shows the numbered text read on this device. **Attach files** lets you choose documents from your device. The [recorded thinking](http://localhost:8765/tools/design-preview.html#thinking) and [file example](http://localhost:8765/tools/design-preview.html#file) open without loading the checkpoint.

For static HTTPS hosting, place the release checkpoint at `checkpoints/whittle-9b.whittlebin` or configure its URL in [checkpoint.mjs](../src/runtime/checkpoint.mjs). A different origin must allow CORS reads. The local server serves application files and one explicit checkpoint. The macOS, iOS and Whittle release links open local placeholders until their publication URLs are available.

To check the release download, native smoke test, model-driven tools, thinking and activity controls in one fresh Chrome profile:

```sh
node tools/benchmark.mjs --model ~/whittle-bench/models/whittle-9b.whittlebin --download --interactive --headless --out bench/results/local-interactive.json
```

The [onboarding design playback](http://localhost:8765/tools/design-preview.html#download) uses a simulated transfer and a recorded model answer. The landing tensor folds 256 genuine signs into a 16 × 4 × 4 wooden block. The shaving becomes the [transparent W mark](../assets/whittle-mark.png) and continues drawing as it moves into the chat header.

## Private document workspace

Choose **Try a question with two files** to attach an itinerary and fare table. Press **Send** to ask the suggested question. Click a citation to see the exact departure or fare. With files attached, Whittle reads them first. A saved Wikipedia edition is available for follow-up lookups, and direct topic questions can retrieve a matching article automatically. Self-contained requests go straight to chat. To request an article lookup explicitly, say “use Wikipedia”. The example works offline after the model loads. [Try the file example](http://localhost:8765/#challenge)

Drop an invoice, a timetable or meeting notes into chat to see two questions drawn from the file. Pick one to ask it, or write your own. Whittle builds the suggestions in the browser from the document’s labels, rows and text. Your draft takes precedence. A citation opens the highlighted passage. If you replace a file and ask what changed, an earlier-version citation opens the earlier copy.

Attach or drop up to eight of your own files. A filename or citation opens a single preview. **File options** lets you replace or remove an attachment. Earlier citations keep the version used for that reply. **Options** beneath the composer contains Wikipedia, thinking, local tools and chat settings.

A request to use a disabled calculator or clock stays in the composer with the Local tools control open. An unrelated attachment can stay in the chat while you work through a puzzle or ask about an encyclopedia topic.

The experimental editor is available with `?documentEditor=1` under **File options** for supported text and rectangular tables. Its ProseMirror bundle and build inputs are local (run `npm ci && npm run build` in `tools/document-editor`, then `node tools/update-offline.mjs` from the repository root).

Click the wooden W to look inside the latest reply, or choose **Inspect reply** beneath an earlier answer. The inspector shows prompt tokens actually evaluated, the observed time to visible answer text and the engine’s real draft decisions. Chrome paint timing is preferred. A visible animation-frame estimate is identified when available. Replies that use direct sampling can replay their initial streamed text instead.

To run selected functional checks offline, use Node 22+, Chrome with hardware WebGPU, the local 9B checkpoint and the ZIMs from the [setup guide](../README.md#4-add-offline-wikipedia). The runner starts its own origin, closes it before chat, and writes reports and screenshots to the chosen output directory.

```sh
node tools/check-offline-workspace.mjs --saved-model --out /tmp/whittle-offline-check
node tools/check-offline-workspace.mjs --checks starters,matrix --out /tmp/whittle-example-check
```

### Release gate

Run `make check` on the finished build. It exercises the complete 192-case matrix on real, offline Chrome alongside the starter, drop-to-citation and multi-turn journeys. A passing run atomically updates the versioned [release report](../bench/results/private-workspace/example-matrix.json). `make verify-gate` checks that report against the current app and test sources. Focused diagnostic runs leave the passing report alone. Both commands use the local project environment.

## Device check, documents and offline reopening

**Check my device** inspects WebGPU, adapter information, subgroup width and estimated browser storage before fetching weights. Its prediction is for the downloadable Whittle 9B release. The model loader uses the same selection rules and reports the actual engine in **Model details**. [Open the device check](http://localhost:8765/#device)

The landing sculpture follows the mouse across the page. Where supported, a dedicated OffscreenCanvas worker draws independently during model loading. The compact W sweeps a highlight while reading a document, wraps around an invisible horizontal cylinder and rolls while thinking and carries a short, even ripple while writing. The adjacent label follows the actual inference events. [Thinking loop](http://localhost:8765/tools/design-preview.html#thinking) · [Writing loop](http://localhost:8765/tools/design-preview.html#writing) · [All four states](http://localhost:8765/tools/design-preview.html#activity) Pause animation and the operating system’s reduced-motion setting keep the label usable with a stationary mark.

The picker reads selectable-text PDF, DOCX body text, OpenDocument Text and UTF-8 text formats (including Markdown, JSON, CSV and TSV). Parsing uses locally hosted PDF.js and fflate. Word and ODT extraction reads the main document, including paragraphs in tables. PDF extraction includes page markers. Image-only scans need OCR beforehand. Structured documents can be up to 16 MiB, with a 4 MiB limit on extracted UTF-8 text. A failed replacement leaves the previous attachment available.

Once **App and model saved** appears, close Whittle, disconnect and reopen the same address in the same browser profile. The versioned app lives in Cache Storage and the verified release checkpoint lives separately in OPFS. A file chosen from disk can also be selected again offline. In **Model details → Change model**, **Remove saved model** deletes Whittle’s downloaded checkpoint and receipt. Storage eviction, clearing site data or changing browser profiles can require another download. After editing shipped assets run `node tools/update-offline.mjs`; `node tools/update-offline.mjs --check` verifies the manifest.

## Offline Wikipedia

Open **Offline Wikipedia** on the landing page or in chat. Download either English mini edition or choose the matching local ZIM. The library verifies Kiwix’s SHA-256 before marking a pack saved. **Physics** (October 2026) is 53,103,685 bytes and contains 88,753 articles. **Top articles** (September 2026) is 296,858,160 bytes and contains 703,608. Mini editions generally contain introductions and infoboxes. [Open the library](http://localhost:8765/#wikipedia) · [Kiwix editions](https://get.kiwix.org/en/faq/)

Library search works without model weights. From chat, choose **Ask Wikipedia**, then **Download & use** on an edition. The download enables local search. Choose its sample question or return to the composer to write your own. The Wikipedia button under **Options** shows the active editions and reopens the library. Switch off an edition or disable **Local tools** to pause retrieval. Topic questions can fetch a matching article before generation. Other messages go straight to the model, which can request a lookup. The transcript records each search. The model receives the numbered passages and can request another search. If an edition cannot be read, the question stays in the composer for retry. The article buttons open a plain-text reading view from browser storage. Each gives the edition, credit and original Wikipedia link. A model can misinterpret a passage. Open its cited article to check the answer.

The app serves the pinned ZIMs as static files from `knowledge/` only on explicit download. Keep this directory when hosting the demo. The service worker caches the local reader alongside the app. Packs live independently in OPFS and can be removed individually from the library. The reader runs in a dedicated worker; it reads slices of the selected archive from disk and never loads it whole. [Reader](../src/zim/)

The default reader is a JavaScript port of the MIT-licensed Rust `zim` crate. It reads zstd and uncompressed clusters; archives that store xz (LZMA2) clusters, written before about 2021, fail with an "Unsupported compression (xz/LZMA2)" error. Suggestions match title prefixes, ignoring case and accents. Search covers article text: after an edition is saved, the library reads every article once and saves a compact full-text index beside it in browser storage (about 5 seconds and 6 MB for Physics, 30 seconds and 29 MB for Top articles on an M-series Mac). The edition is usable while it indexes; until the index exists, search matches titles only, and the next search resumes indexing in the background. Results are ranked by BM25 over the article text with a title bonus and carry plain-text snippets. Add `?zimReader=libzim` to the address (or set `localStorage['whittle-zim-reader']='libzim'`) to use the openZIM libzim worker with its Xapian full-text search instead. [Full-text index](../src/zim/zim-fulltext.mjs) [Physics publisher checksum](https://download.kiwix.org/zim/wikipedia/wikipedia_en_physics_mini_2026-10.zim.meta4) · [Top articles publisher checksum](https://download.kiwix.org/zim/wikipedia/wikipedia_en_top_mini_2026-09.zim.meta4) · [Reader sources](../knowledge/reader/openzim-source.tar.gz)

## Streaming Markdown

Whittle formats replies and visible thinking as tokens arrive. The Markdown lexer runs locally. The view retains unchanged DOM nodes while lists, emphasis, links, tables and fenced code develop. Model-authored HTML appears as text and image descriptions stay local. The browser regression in `tests/browser/check-markdown.mjs` exercises split delimiters, incomplete fences, node identity and inert remote images.
