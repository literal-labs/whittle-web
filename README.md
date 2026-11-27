# Whittle WebGPU chat

Whittle runs a Qwen3.5 9B ternary language model in a browser worker on WebGPU. Chat, generated reasoning and tool arguments stay on the device. The interface loads its fonts, artwork and code from the static site.

To check this yourself, load the model, keep the tab open, disconnect and ask a new question. The calculator also works on its first use offline. **Try it offline** on the landing page and **Verify privacy** above chat open the same guide, including instructions for watching the browser's Network panel during a reply. [Open the privacy guide](http://localhost:8765/#privacy)

## First run on a new Mac

This walkthrough follows the tested setup on an Apple Silicon Mac. For a real chat you need a copy of **`whittle-9b.whittlebin`** from the Whittle team. That file contains the model weights (2.47 GB). You can develop the interface and run the portable tests before obtaining it. Git supplies the app, including its browser libraries and fonts. Python serves the files on your Mac and Chrome runs inference on your GPU.

### 1. Get the app

Install Google Chrome in **Applications**. Open **Terminal** and run `git --version` and `python3 --version`. If macOS offers to install its Command Line Tools, accept and let the installation finish. If Python is missing, install Python 3 for macOS. [Chrome installer](https://www.google.com/chrome/) · [Python installer](https://www.python.org/downloads/macos/)

```sh
git clone https://github.com/literal-labs/whittle-web.git
cd whittle-web
```

Run the remaining commands from this folder. If Git reports “Repository not found”, open the repository in a browser signed in to your Literal Labs GitHub account to confirm access. Use that same account for Git. [Repository](https://github.com/literal-labs/whittle-web)

### 2. Put the model where Whittle can find it

Save the team's `whittle-9b.whittlebin` in **Downloads**, then run the following. The last command checks every byte against the expected release and should print `whittle-9b.whittlebin: OK`.

```sh
mkdir -p ~/whittle-bench/models
cp -n ~/Downloads/whittle-9b.whittlebin ~/whittle-bench/models/
(cd ~/whittle-bench/models && echo 'e3bf5b44a31e83d4e51e7d5d8ba9ba1b0f0fb0be93b12f9921b90a371e7e8969  whittle-9b.whittlebin' | shasum -a 256 -c -)
```

If the checksum fails, ask for a fresh copy and replace the file in `~/whittle-bench/models/`. Allow several GB of free disk space for the model and Chrome's saved copy. If you are waiting for the model, you can still do step 3 and open **Check my device**.

### 3. Start chat and check your first answer

```sh
python3 tools/serve.py --port 8765
```

Leave that Terminal window open. Go to [Whittle on localhost](http://localhost:8765/) in Chrome.

1. Choose **Check my device**. Look for a WebGPU adapter. If Chrome cannot find one, enable graphics acceleration in Chrome's system settings and relaunch it.
2. Choose **Download model**. This copies the release file from your local Python server into browser storage and verifies its checksum. Wait for the chat box. Future visits offer **Open saved model**.
3. Open **More examples → Try the calculator**. The answer to 48,213 × 7,919 is **381,798,747**. Open the calculator entry in the reply to see the arithmetic that actually ran.
4. Open **Model details** below chat to see the selected runtime and GPU check. To try a private document, drop a text file into chat, choose a suggested question and click a citation to open its source.

Press **Control-C** in Terminal to stop the server. If port 8765 is already in use, run the command with `--port 8767` and open `http://localhost:8767/`. If **Download model** reports a missing file, check step 2 or use **Choose local file** and select your checkpoint directly.

If you only need chat, you're ready. The next two sections reproduce the optional Wikipedia and release-test setup.

### 4. Add offline Wikipedia

A fresh clone leaves the Wikipedia archives on the publisher's server. Open another Terminal in the repository folder and run these commands to download the two editions used in the tests (350 MB combined). The final two lines should each report `OK`.

```sh
curl -fL --retry 2 -o knowledge/wikipedia_en_physics_mini_2026-10.zim https://download.kiwix.org/zim/wikipedia/wikipedia_en_physics_mini_2026-10.zim
curl -fL --retry 2 -o knowledge/wikipedia_en_top_mini_2026-09.zim https://download.kiwix.org/zim/wikipedia/wikipedia_en_top_mini_2026-09.zim
echo 'b7c409786d17cbaee9fb8d8baa9d7f9210747240d482cd98ba4b518796ff710c  knowledge/wikipedia_en_physics_mini_2026-10.zim' | shasum -a 256 -c -
echo '9e75b5f03b4ff61864772d811bd9715c9cdc27a429229abb779aaa3cc3aa8e05  knowledge/wikipedia_en_top_mini_2026-09.zim' | shasum -a 256 -c -
```

In chat, open **Options → Add Wikipedia**, choose **Download & use** on Physics, then choose its sample question. The app copies the edition from localhost into this browser. Click a source beneath the answer to read the article offline. If Kiwix has rotated an edition out of its catalog, ask the team for the exact filename above and verify the checksum. Git ignores these downloads and the model weights.

### 5. Reproduce the release check

For this step install Node.js 22 or newer. Run `node --version` and `make --version` in Terminal. On macOS, `make` comes with the Command Line Tools from step 1. Keep Chrome in `/Applications/Google Chrome.app`, the model in the step 2 folder and both Wikipedia files in `knowledge/`. [Node.js installer](https://nodejs.org/en/download)

```sh
make check
make verify-gate
```

`make check` starts its own server and disposable Chrome profile, takes them offline for inference, and exercises all **192 example configurations** with the real model. Leave it running until it prints `Release gate passed all 192 configurations`. A successful run writes the answers, tool calls and citation checks to the release report. `make verify-gate` is the quick check that the saved report matches the current app and test code. [Release report](bench/results/private-workspace/example-matrix.json)

## Working on Whittle

| I want to… | Where to start |
| --- | --- |
| Run the developer checks or prepare a change | [Contributing](CONTRIBUTING.md) |
| Follow a message from the composer to the GPU and back | [Architecture and source map](docs/architecture.md) |
| Use attachments, citations, Wikipedia or offline storage | [Chat guide](docs/chat.md) |
| Understand checkpoint loading, engine selection and GPU parity | [Inference](docs/inference.md) |
| Reproduce a speed measurement or compare it with the iPhone run | [Benchmarks](docs/benchmarks.md) |
| Read the experiments and their results | [Engineering log](PERFORMANCE_LOG.md) |

The project license and third-party notices are included in the repository. [License](LICENSE) · [Notices](NOTICE)
