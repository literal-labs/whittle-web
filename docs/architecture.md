# Architecture

Whittle serves static files. Python delivers the page, scripts and optional downloads over loopback. Once the app and model are available, Chrome can run an entire conversation with that server stopped.

## Follow one message

1. The root page loads `chat.mjs`. It owns the composer, the transcript and the files attached to this conversation. Pressing Send snapshots the active files and settings for this turn. [Chat entry point](../chat.mjs)
2. A dedicated module worker owns model loading, the inference session and generation. It reads the selected evidence and runs local tools. The Wikipedia library reads installed editions through its own local reader. [Inference worker](../worker.mjs) · [Wikipedia](../src/wikipedia/)
3. The tokenizer formats the prompt. The session evaluates tokens, the selected engine dispatches WebGPU work, and the generation loop sends incremental text back to the page. [Tokenizer](../src/runtime/tokenizer.mjs) · [Session](../src/runtime/forward.mjs) · [Generation loop](../src/runtime/inference.mjs) · [GPU kernels](../kernels/)
4. The page updates Markdown as tokens arrive. Tool events record the actual inputs and results. A clickable file citation must refer to a passage read during that turn. The reader opens that revision even after a replacement. [Streaming Markdown](../src/chat/markdown-view.mjs) · [Document workspace](../src/documents/document-workspace.mjs)

## Finding the owner of a change

| Area | Source |
| --- | --- |
| Page structure and appearance | [HTML](../index.html), [CSS](../style.css), [animation and setup](../src/ui/) |
| Chat controls, sampling settings, Markdown and local tool formats | [Chat](../src/chat/) |
| Parse a file, select passages, suggest questions or open a citation | [Documents](../src/documents/) |
| Install a Wikipedia edition, search it or display an article | [Wikipedia](../src/wikipedia/) and its [ZIM reader](../src/zim/) |
| Load weights, select a device, evaluate a token or change decoding | [Runtime](../src/runtime/) and [kernels](../kernels/) |
| Add a measured workload or inspect an archived run | [Benchmark panel and workloads](../bench/), [fixtures](../bench/fixtures/) and [results](../bench/results/) |
| Reproduce a user journey | [Browser tests](../tests/browser/) and [runner](../tools/check-offline-workspace.mjs) |

## Storage and deployment

The service worker lives at the root so its scope includes the entire app. It verifies each static asset before caching a revision. The model and Wikipedia editions are explicitly downloaded into browser file storage and checked separately. The on-device inference worker, service worker, page and benchmark CLI have distinct entry points. All use ordinary ES modules. [Service worker](../offline-worker.mjs) · [Asset inventory](../tools/app-files.mjs) · [Checkpoint verification](../src/runtime/checkpoint.mjs)

New browser code belongs in the corresponding directory under `src/`. Update the offline manifest after changing shipped files. The benchmark runner and its frozen campaign copies use the same asset inventory as the offline app. Released experiment snapshots in `bench/results/` retain the code and paths used for those measurements.
