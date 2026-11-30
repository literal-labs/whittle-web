# Browser support

Whittle is tested with Google Chrome on Apple silicon Macs. Other browsers and GPUs that pass the checks below can run it, but we don't test them, and on GPUs other than Apple's the app uses a slower runtime.

## What the app checks

Check my device, on the landing page, runs the same checks the model loader uses, before anything is downloaded.

| Requirement | Why | What happens without it |
| --- | --- | --- |
| A secure page: `localhost` or HTTPS | Browsers only offer WebGPU to secure pages. | "WebGPU is unavailable." |
| WebGPU (`navigator.gpu`) | The model runs in WebGPU compute shaders. | "WebGPU is unavailable." |
| A GPU adapter | The app asks for the high-performance adapter. | "No WebGPU adapter is available." Turn on graphics acceleration in the browser's settings. |
| A hardware adapter | A software adapter works, but very slowly. | A warning that generation may be very slow. |
| `Float16Array` | The worker converts half-precision values with it. | "This browser needs Float16Array support." |
| Origin private file system (`navigator.storage.getDirectory`) | The app saves the 2.47 GB model and any Wikipedia editions there. | The download is unavailable. Choose local file still loads the model from disk each visit. |
| Free browser storage of about 2.6 GB | The model, plus 5% headroom, is checked before downloading. | The app says how much space it needs and offers Choose local file instead. |
| Service workers | The app saves itself for offline use. | Chat works online, but the app can't reopen without a network. |

## Which runtime it uses

The app picks a runtime from what the GPU adapter reports, and Check my device and Model details both show the choice.

| Adapter | Runtime | Shown as |
| --- | --- | --- |
| Apple GPU with WebGPU subgroups of exactly 32 lanes | The whole model stays on the GPU, and the model's multi-token predictor drafts several tokens for each pass | Fastest |
| Any other adapter | Each projection runs on the GPU in turn, with the rest of the step in the worker | Compatible: slower, for GPUs without subgroup support |

The fast runtime needs the `subgroups` WebGPU feature. Browsers that don't expose it, or GPUs with other subgroup widths, use the compatible runtime. [How inference runs](inference.md) describes both.

## Memory

The packed model weights take about 1.94 GiB of GPU buffers. In testing on an M2 Pro, the app's own GPU buffers peaked at 2.64 GiB, before the driver's overhead, the worker's memory and the browser's. Have several GiB of memory free. A GPU can refuse the allocation even when its per-buffer limits are large enough; loading then stops with the GPU's error message.

## Images

Whittle 9B is a vision-language model, but this app sends it text only. To ask about images, use [whittle-engine](https://github.com/literal-labs/whittle-engine) or [whittle-llama.cpp](https://github.com/literal-labs/whittle-llama.cpp).
