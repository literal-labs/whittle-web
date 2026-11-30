# Host Whittle on your own site

Whittle is a static site, so any web server or object store that serves files over HTTPS can host it. There is no build step and nothing runs on the server. This guide covers which files to publish, where the model goes and which headers matter. To put the app inside a page of your own, read [Embed in your page](embed.md) as well.

## Files to publish

Publish the files listed in [`offline-manifest.mjs`](../offline-manifest.mjs), plus `offline-worker.mjs` and `offline-manifest.mjs` themselves, all in one folder with their paths unchanged. The service worker saves every file in the manifest when someone first opens the app and gives up if any is missing, so publish all of them.

Then add the downloads beside them:

| Path | File | Size |
| --- | --- | --- |
| `checkpoints/whittle-9b.whittlebin` | The model: `whittle-9b-WTG2_0.whittlebin` from [Hugging Face](https://huggingface.co/literal-labs/whittle-9b), saved under this name. To download it, accept the licence on the model page while signed in to Hugging Face. | 2.47 GB |
| `knowledge/wikipedia_en_physics_mini_2026-10.zim` | Optional: Wikipedia physics edition from [Kiwix](https://download.kiwix.org/zim/wikipedia/) | 53 MB |
| `knowledge/wikipedia_en_top_mini_2026-09.zim` | Optional: Wikipedia top articles edition from Kiwix | 297 MB |

To keep the model or the editions somewhere else, such as a CDN, set `checkpointUrl`, `knowledgeUrl` or `packUrls` as described in [Embed in your page](embed.md#settings). The app downloads them only when someone asks, and checks each one's SHA-256 before saving it.

After you change any file the app ships, run `node tools/update-offline.mjs` to regenerate the manifest. Otherwise browsers keep the old version, or refuse to save the new one.

## Headers

| What | Header | Why |
| --- | --- | --- |
| JavaScript modules | `Content-Type: text/javascript` for `.mjs` and `.js` | Browsers refuse to run module scripts and module workers with any other type. Some servers don't know `.mjs`. |
| WebAssembly | `Content-Type: application/wasm` for `.wasm` | Needed for streaming compilation. |
| App files | `Cache-Control: no-cache` | The file names don't change between versions. The service worker checks each file's hash when it saves a new version and stops if an HTTP cache hands it an old copy. |
| `offline-worker.mjs` | `Cache-Control: no-cache` | Browsers look for a new service worker on each visit. |
| Model and Wikipedia files | Range requests answered with `206 Partial Content` | A download that stops part-way continues from where it left off. A server that ignores Range sends the whole file again, which still works. |
| Model and Wikipedia files on another origin | `Access-Control-Allow-Origin` (`*` is fine) and allow the `Range` request header | The app reads them with `fetch`, without cookies or a referrer. |
| Model and Wikipedia files at a versioned URL | `Cache-Control: public, max-age=31536000, immutable` | Safe only when the URL changes with the file, for example a folder named after its SHA-256. |

You don't need `Cross-Origin-Opener-Policy` or `Cross-Origin-Embedder-Policy`. The app doesn't use `SharedArrayBuffer`, so it doesn't need a cross-origin isolated page. If your site already sends `Cross-Origin-Embedder-Policy: require-corp`, serve a model on another origin with CORS headers as above, and it will load.

The page must be served over HTTPS, because browsers only offer WebGPU and service workers to secure pages. `localhost` counts as secure for testing.

## Check your deployment

1. Open the page in Chrome with the developer tools' Network panel open, and choose Check my device.
2. Choose Download model and watch the model's request. It should be a single `GET` that ends with status 200, or 206 after a resumed download.
3. When App and model saved appears, switch the Network panel to Offline and reload. The app should open and load the saved model.

The local server in `tools/serve.py` shows the smallest setup that works: it serves the repository with `Cache-Control: no-cache` and maps `checkpoints/whittle-9b.whittlebin` to the model file.
