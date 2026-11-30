# Architecture

Whittle is a set of static files: one HTML page, ES modules, workers and WGSL shaders, with no build step. Any server can deliver them, and once the app and the model are saved, the browser can run a whole conversation with the server switched off.

## Follow one message

1. The page loads [`chat.mjs`](../chat.mjs), which owns the message box, the transcript and the files attached to the conversation. Pressing Send takes a snapshot of the active files and settings for this turn.
2. A module worker, [`worker.mjs`](../worker.mjs), owns model loading, the inference session and generation. It reads the selected passages from your files and runs the local tools. Wikipedia lookups go through their own reader worker in [`src/wikipedia/`](../src/wikipedia/).
3. The [tokeniser](../src/runtime/tokenizer.mjs) formats the prompt. The [session](../src/runtime/forward.mjs) evaluates tokens, the chosen runtime dispatches the [GPU kernels](../kernels/), and the [generation loop](../src/runtime/inference.mjs) sends text back to the page as it is produced.
4. The page renders [Markdown as it streams](../src/chat/markdown-view.mjs). Tool entries record the real inputs and results. A citation can only point at a passage that was read during that turn, and the [document workspace](../src/documents/document-workspace.mjs) opens the version that was read, even after the file is replaced.

## Where to make a change

| To change | Look in |
| --- | --- |
| Page structure and appearance | [`index.html`](../index.html), [`style.css`](../style.css) and the animation and setup code in [`src/ui/`](../src/ui/) |
| Chat controls, sampling settings, Markdown and the local tools | [`src/chat/`](../src/chat/) |
| Reading a file, choosing passages, suggesting questions or opening a citation | [`src/documents/`](../src/documents/) |
| Installing a Wikipedia edition, searching it or showing an article | [`src/wikipedia/`](../src/wikipedia/) and the ZIM reader in [`src/zim/`](../src/zim/) |
| Loading weights, choosing a device, evaluating a token or decoding | [`src/runtime/`](../src/runtime/) and [`kernels/`](../kernels/) |
| Settings from a page that hosts the app | [`src/runtime/host-config.mjs`](../src/runtime/host-config.mjs) |
| Benchmark workloads and archived runs | [`bench/`](../bench/), with [fixtures](../bench/fixtures/) and [results](../bench/results/) |
| Replaying a user journey in Chrome | [`tests/browser/`](../tests/browser/) and its runner, [`tools/check-offline-workspace.mjs`](../tools/check-offline-workspace.mjs) |

New browser code belongs in the matching folder under `src/`.

## Storage and offline use

The [service worker](../offline-worker.mjs) sits at the app's root so that its scope covers the whole app. It checks the hash of every file before caching a version. [`tools/app-files.mjs`](../tools/app-files.mjs) lists the files the app ships, and `node tools/update-offline.mjs` writes them and their hashes into [`offline-manifest.mjs`](../offline-manifest.mjs). Run it after changing any shipped file. The benchmark runner and its frozen campaign copies use the same list.

The model and the Wikipedia editions are only downloaded when someone asks. They go into the browser's private file storage, and each is checked on its own ([`src/runtime/checkpoint.mjs`](../src/runtime/checkpoint.mjs)).

The page, the inference worker, the service worker and the benchmark command line each have their own entry point, and all of them are ordinary ES modules.
