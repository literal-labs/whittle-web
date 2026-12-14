# Run Whittle locally

This guide serves the app and the model from your own machine and loads them into Chrome. The steps are written for a Mac, which is where the app is tested; the same commands work on Linux.

## What you need

- Google Chrome with graphics acceleration on (it is by default). [Browser support](browser-support.md) lists what the app checks for.
- Git and Python 3. On a Mac, running `git --version` in Terminal offers to install Apple's command-line tools if they are missing, and those include both.
- About 5 GB of free disk space. You keep one copy of the model on disk, and the browser saves its own.

## 1. Get the app

```sh
git clone https://github.com/literal-labs/whittle-web.git
cd whittle-web
```

Run the rest of the commands from this folder.

## 2. Get the model

The model is `whittle-9b-WTG2_0.whittlebin` (2.47 GB) on [Whittle 9B on Hugging Face](https://huggingface.co/literal-labs/whittle-9b), with a `SHA256SUMS` file beside it. The repository also holds other files, such as `whittle-9b-WTG1_0.whittlebin` and `whittle-9b-vision.whittlebin`, which the browser app doesn't use.

The download needs two things first:

1. Open the model page while signed in to Hugging Face and accept the Literal Labs Non-Production Licence. Access is granted straight away.
2. Sign in on the command line once with `hf auth login`. The `hf` command comes with `pip install -U huggingface_hub`.

The tools look for models in the folder named by the `WHITTLE_MODELS` environment variable, which defaults to `~/models/whittle`, so download both files there and check the model:

```sh
hf download literal-labs/whittle-9b config.json whittle-9b-WTG2_0.whittlebin SHA256SUMS --local-dir ~/models/whittle
(cd ~/models/whittle && shasum -a 256 -c --ignore-missing SHA256SUMS)
```

If you'd rather use your browser, download both files from the model page (after accepting the licence) and move them into place:

```sh
mkdir -p ~/models/whittle
mv ~/Downloads/whittle-9b-WTG2_0.whittlebin ~/Downloads/SHA256SUMS ~/models/whittle/
```

To keep models somewhere else, set `WHITTLE_MODELS` (for example `export WHITTLE_MODELS=/Volumes/models/whittle`) or pass `--model` to the server.

The checksum command should print `whittle-9b-WTG2_0.whittlebin: OK`. A copy you saved earlier as `whittle-9b.whittlebin` holds the same bytes, and the tools still find it under that name. If it doesn't, download the model again. The release file's SHA-256 is `e3bf5b44a31e83d4e51e7d5d8ba9ba1b0f0fb0be93b12f9921b90a371e7e8969`, and the app checks it again after every download.

## 3. Start the server

```sh
python3 tools/serve.py --port 8765
```

It prints `Whittle is available at http://localhost:8765/` and listens only on your own machine (127.0.0.1). Leave the Terminal window open while you use the app, and press Control-C to stop it.

| Option | Default | Use it to |
| --- | --- | --- |
| `--port` | `8765` | pick another port if 8765 is taken, such as `--port 8767` |
| `--model` | `$WHITTLE_MODELS/whittle-9b-WTG2_0.whittlebin`, where `WHITTLE_MODELS` defaults to `~/models/whittle` | serve the model from somewhere else |
| `--directory` | this repository | serve a different copy of the app |

`make serve` runs the same command with the default port.

## 4. Load the model

Open <http://localhost:8765/> in Chrome.

1. Choose Check my device. It names your GPU adapter, says which runtime the app will use and estimates how much browser storage is free. If it finds no adapter, turn on graphics acceleration in Chrome's settings and relaunch Chrome.
2. Choose Download model. The app copies the model from your local server into the browser's private storage and checks its SHA-256. When the chat box appears, the model is ready. On later visits, Open saved model skips the copy.
3. Open More examples and choose Try the calculator. The answer to 48,213 × 7,919 is 381,798,747. Open the calculator entry under the reply to see the sum that ran.
4. Open Model details, below the chat, to see the runtime and GPU the app chose.

Choose local file is the other way in. It loads a `.whittlebin` straight from disk without saving a copy in the browser.

To see that nothing leaves your device, wait until App and model saved appears, disconnect from the network and ask a new question. Verify privacy, above the chat, explains how to watch Chrome's Network panel during a reply.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| Download model reports a missing file | Check the model is at `~/models/whittle/whittle-9b-WTG2_0.whittlebin` (or in your `WHITTLE_MODELS` folder), or start the server with `--model` and the file's path. |
| The port is already in use | Start the server with another port, such as `--port 8767`, and open that address. |
| "WebGPU is unavailable" | Open the app on `localhost` or over HTTPS, in a browser with WebGPU. See [browser support](browser-support.md). |
| "WebGPU reports a software adapter" | Chrome is not using your GPU. Turn on graphics acceleration and relaunch. Replies will be very slow until you do. |
| The browser doesn't have room to save the model | Free some disk space and press Download again. A download that stopped part-way continues from where it left off. |
| The model doesn't load on a GPU with little memory | The model needs about 2 GB of GPU buffers plus working space. Close other GPU-heavy tabs and apps. |

## Next

- [Using Whittle](chat.md) covers the chat controls, attachments and citations.
- [Offline Wikipedia](offline-wikipedia.md) adds an encyclopedia the model can search.
- [Hosting](hosting.md) explains how to serve the app from a website instead of your own machine.
