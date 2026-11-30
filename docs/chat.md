# Using Whittle

This guide covers the chat itself: the controls, local tools, sampling settings, attachments and citations, and how to check that your data stays on your device. [Run it locally](run-locally.md) gets the app and the model loaded first.

## Chat controls

Enter sends a message and Shift-Enter starts a new line. Stop interrupts a reply. New chat clears the conversation and keeps the model loaded. Model details, below the chat, shows the runtime and the model file in use.

Options, below the message box, holds the switches:

- Thinking lets the model reason before it answers. Thinking has its own token budget and always leaves room for the answer.
- Local tools lets the model call a calculator, a clock, a word counter and a search over your attached files, and read each result. Every tool works offline.
- Show details reveals the model's reasoning, and lets you expand each tool entry to see its arguments and result. With details hidden, a compact entry stays in the transcript. Each entry says whether the app ran the lookup itself or the model asked for it, and a reply that used no tools says so.

Thinking and Local tools start off, which is the fastest way to chat. A conversation can be up to 8,192 tokens long, and a reply up to 4,096 tokens across as many as four tool calls.

To try the whole tool loop, open More examples and choose Try the calculator. The calculator takes ordinary arithmetic, such as `48213 * 7919`, and the model calls it in Qwen's function-call format.

## Sampling settings

Chat settings lets you edit the system prompt (the app fills in `{date}` on your device) and choose how the model picks each token. Changes last until you close the tab.

| Setting | How it picks tokens |
| --- | --- |
| Fast (default) | Always the most likely token, with drafting turned on so several tokens can be accepted per step. A reply that starts repeating its last block stops there, and a line of reasoning that repeats itself ends so the answer can follow. Answers are repeatable. |
| Model card | Samples as the model card recommends. With thinking on: temperature 1.0, top-p 0.95, top-k 20, min-p 0 and presence penalty 1.5. With thinking off: temperature 0.7 and top-p 0.8, the rest the same. |
| Balanced, Precise, Creative, Code | Presets with their own temperature, top-k, top-p, min-p, presence and repetition settings for the thinking and answer phases. |

The release tests use Fast, because they check exact facts and citations. In those tests, sampling paraphrased times and amounts, and got a short reasoning question wrong in about one sampled reply in eleven. A reply that quotes your files, a tool or Wikipedia always takes the most likely token, whichever setting you choose.

Each sampled reply uses its own random seed. Open the page with `?seed=N` to make sampled replies repeatable: reply *i* uses seed N + *i*. `?today=YYYY-MM-DD` gives the model that date instead of today's, which the release test uses so that its runs agree on any day. You can also change the thinking budget, the reply length limit and each phase's sampling values.

## Attachments and citations

Attach files, or drop them into the chat, to ask questions about them. Whittle reads:

- PDFs with selectable text (scans need OCR first)
- Word `.docx` and OpenDocument `.odt` files, including text in tables
- UTF-8 text, including Markdown, JSON, CSV and TSV

A file can be up to 16 MiB, with up to 4 MiB of extracted text, and you can attach up to eight. Parsing happens in the browser with local copies of PDF.js and fflate.

When you drop in a file, the app suggests two questions drawn from its headings, rows and text. Pick one, or write your own. With files attached and Local tools on, each message starts with a file read that appears in the transcript. A short file is read in full, with numbered lines; a longer one supplies the most relevant passages. The model can also search the files for exact text.

Each citation in a reply opens the passage, row or PDF page it came from, highlighted. File options lets you replace or remove an attachment. A replaced file is used from the next message on, and earlier citations still open the version they quoted. A failed replacement leaves the previous file in place. New chat clears that history.

Try a question with two files attaches a sample itinerary and fare table and suggests a question about them. It works offline once the model has loaded. Search a local file does the same with a set of field notes.

An experimental editor for text and simple tables is available under File options when you open the page with `?documentEditor=1`. Its bundle is built from [`tools/document-editor`](../tools/document-editor/): run `npm ci && npm run build` there, then `node tools/update-offline.mjs` from the repository root.

## Wikipedia

Options also holds offline Wikipedia, which lets the model look up articles in an edition saved in your browser. [Offline Wikipedia](offline-wikipedia.md) explains how to add one and how it is used.

## Inspect a reply

Click the W beside the Whittle name to look inside the latest reply, or choose Inspect reply under an earlier one. The inspector shows the prompt tokens the model evaluated, how long the first visible words took, and, where the runtime drafts ahead, each draft it proposed and how many tokens were accepted. Every number comes from that reply. Sampled replies don't draft, so for those the inspector replays the first streamed text instead.

## Privacy and offline use

Everything runs in the browser: the model, file reading, search, Wikipedia and the tools. To see that for yourself, open Verify privacy above the chat. It explains how to watch the Network panel in Chrome's developer tools while a reply streams.

Once App and model saved appears, you can close Whittle, disconnect and reopen the same address in the same browser profile. The app lives in the browser's Cache Storage and the checked model lives separately in its private file storage. A model you chose from disk can be chosen again offline.

To delete the saved model, open Model details, then Change model, then Remove saved model. Clearing the site's data, switching browser profile or the browser reclaiming storage also removes it, and the next visit downloads it again.

## Animation

The carved wooden W on the landing page follows your pointer and shows download and loading progress. In the chat header it shows what the model is doing: a highlight sweeps across it while a file is read, it rolls while the model thinks, and a ripple runs through it while it writes. The label next to it follows the same events. Pause animation, or your system's reduced-motion setting, keeps the W still and the label working.

Open `/tools/design-preview.html` on the local server to watch the onboarding, thinking and writing animations, and a recorded reply, without loading the model.
