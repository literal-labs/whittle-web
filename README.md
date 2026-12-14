<p align="center">
  <img src="assets/whittle-mark.png" width="112" height="112" alt="Whittle">
</p>

<h1 align="center">Whittle Web</h1>

<p align="center">Whittle 9B, a ternary vision-language model, running in your browser on WebGPU.</p>

<p align="center">
  <a href="https://www.literal-labs.ai/demos/whittle/">Try the demo</a> ·
  <a href="https://huggingface.co/literal-labs/whittle-9b">Model on Hugging Face</a> ·
  <a href="https://www.literal-labs.ai/docs/whittle/">Whittle docs</a> ·
  <a href="LICENSE.md">Licence</a>
</p>

Whittle Web runs Whittle 9B, Literal Labs' 9-billion-parameter vision-language model with weights of -1, 0 and +1, inside a Chrome tab. The model is a single 2.47 GB file. The app downloads it once, keeps it in the browser's own storage and runs it on your GPU through WebGPU, so your messages, your files and the model's reasoning stay on your device. Once it has loaded you can disconnect from the network and carry on chatting.

The app is a static site: plain ES modules, WGSL kernels, a few workers and no build step. You can try it on our website, run it from this repository with a small Python server, or host it in a page of your own. In the browser Whittle 9B reads text; to give it images, use one of the [other runtimes](#other-ways-to-run-whittle-9b).

<p align="center"><img src="docs/images/landing.png" width="800" alt="Whittle Web's landing page: the Whittle wordmark beside a knife carving a W-shaped shaving from a block of weights, with Download model and Choose local file buttons"></p>

## Try it

Open the [Whittle 9B demo](https://www.literal-labs.ai/demos/whittle/) in a desktop browser with WebGPU. It checks your device before it downloads anything. See [browser support](docs/browser-support.md) for what the app needs.

## Run it locally

You need Git, Python 3 and Chrome, and about 5 GB of free disk space: one copy of the model on disk and one in the browser.

1. Clone the app:

   ```sh
   git clone https://github.com/literal-labs/whittle-web.git
   cd whittle-web
   ```

2. Open [Whittle 9B on Hugging Face](https://huggingface.co/literal-labs/whittle-9b) while signed in and accept the Literal Labs Non-Production Licence. Access is granted straight away. Then sign in on the command line once with `hf auth login` (the `hf` command comes with `pip install -U huggingface_hub`).

3. Download the model and its checksums into `~/models/whittle`, then check the download. The last command should print `whittle-9b-WTG2_0.whittlebin: OK`.

   ```sh
   hf download literal-labs/whittle-9b config.json whittle-9b-WTG2_0.whittlebin SHA256SUMS --local-dir ~/models/whittle
   (cd ~/models/whittle && shasum -a 256 -c --ignore-missing SHA256SUMS)
   ```

   You can also download both files in your browser and move them into `~/models/whittle`.

4. Start the local server and leave it running:

   ```sh
   python3 tools/serve.py --port 8765
   ```

5. Open <http://localhost:8765/> in Chrome. Choose Check my device, then Download model. The app copies the model from your local server into browser storage and checks its SHA-256. On later visits, Open saved model skips the copy.

To check it works, open More examples and choose Try the calculator. The answer to 48,213 × 7,919 is 381,798,747. The [local setup guide](docs/run-locally.md) covers server options and what to do when something goes wrong.

## What it does

- Chat with thinking on or off, and stop a reply part-way.
- Let the model call local tools: a calculator, a clock, a word counter and a search over your files.
- Attach PDFs, Word and OpenDocument files or plain text, ask about them and open each citation at the passage it came from.
- Download an offline edition of Wikipedia and ask questions that cite its articles.
- Keep working with the network off, once the app and the model are saved.
- Look inside a reply to see the tokens it evaluated and, where the runtime drafts ahead, which draft tokens the model accepted.


<p align="center"><img src="docs/images/ask-about-files.png" width="720" alt="The chat with a file attached and two suggested questions: How much is due on this invoice? and When is payment due?"></p>

## Guides

| Guide | What it covers |
| --- | --- |
| [Run it locally](docs/run-locally.md) | The local server, where the model goes, checks and troubleshooting |
| [Browser support](docs/browser-support.md) | What the app needs from the browser and GPU, and which runtime it picks |
| [Using Whittle](docs/chat.md) | Chat controls, tools, sampling settings, attachments, citations and privacy |
| [Offline Wikipedia](docs/offline-wikipedia.md) | Downloading an edition, searching it and how the reader works |
| [Embed in your page](docs/embed.md) | Running the app inside another page and the settings that page can pass |
| [Hosting](docs/hosting.md) | Serving the app and the model from your own site, headers and caching |
| [Architecture](docs/architecture.md) | Following a message from the composer to the GPU and back, and a source map |
| [How inference runs](docs/inference.md) | Loading the model, the GPU engines, sampling and the GPU check |
| [Benchmarks](docs/benchmarks.md) | Reproducing the speed measurements |

## Other ways to run Whittle 9B

- [whittle-engine](https://github.com/literal-labs/whittle-engine) runs the model at full speed on Apple silicon Macs and iPhones, with an OpenAI-compatible server. It also reads images.
- [whittle-llama.cpp](https://github.com/literal-labs/whittle-llama.cpp) is a llama.cpp fork that runs the GGUF version of the model with `llama-cli`, `llama-server` and `llama-bench`.
- The [Whittle docs](https://www.literal-labs.ai/docs/whittle/) have a quick start for each runtime.

## Further reading

- [Whittle 9B launch post](https://www.literal-labs.ai/benchmarks/whittle-9b-ternary-llm.html)
- [Whittle 9B whitepaper](https://www.literal-labs.ai/benchmarks/whittle-9b-whitepaper.html)
- [Model card on Hugging Face](https://huggingface.co/literal-labs/whittle-9b)

## Contributing

Bug reports and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains the checks to run, which need no model, and the release test, which does.

## Work with us

We're hiring at every level: research scientists and research engineers; frontend, backend, full stack and embedded engineers; and DevOps and cloud infrastructure engineers. [See careers](https://www.literal-labs.ai/careers/?ref=github).

## Licence

Whittle Web and the Whittle 9B model are licensed under the [Literal Labs Non-Production Licence (version 1.0)](LICENSE.md): you may use them for research, testing, non-commercial development and internal evaluation, but not in production or for commercial gain. For any other use, contact [service@literal-labs.ai](mailto:service@literal-labs.ai). The latest version of the licence is always at [literal-labs.ai/about/non-production-licence.html](https://www.literal-labs.ai/about/non-production-licence.html). Third-party code keeps its own licence; [NOTICE](NOTICE) lists it.

<p>
  <a href="https://www.literal-labs.ai/"><img src="assets/literal-labs.svg" width="120" alt="Literal Labs"></a>
</p>
