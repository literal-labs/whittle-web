# Offline Wikipedia

Whittle can answer questions from an English Wikipedia edition saved in your browser, and cite the articles it used. Like the model, the edition stays on your device and works offline.

## Editions

The app offers two of Kiwix's English "mini" editions, which hold each article's introduction and infobox:

| Edition | File | Size | Articles |
| --- | --- | --- | --- |
| Physics (October 2026) | `wikipedia_en_physics_mini_2026-10.zim` | 53,103,685 bytes | 88,753 |
| Top articles (September 2026) | `wikipedia_en_top_mini_2026-09.zim` | 296,858,160 bytes | 703,608 |

Article text is by Wikipedia contributors under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), packaged by [Kiwix](https://get.kiwix.org/en/faq/).

## Add an edition

Open Offline Wikipedia on the landing page, or Options and then Wikipedia in the chat. Choose Download & use on an edition, or choose a copy of the ZIM file you already have. The app checks the file against Kiwix's SHA-256 before it marks the edition as saved, and then offers a sample question.

When you run the app locally, the server sends the editions from the `knowledge/` folder, so download them there first:

```sh
curl -fL --retry 2 -o knowledge/wikipedia_en_physics_mini_2026-10.zim https://download.kiwix.org/zim/wikipedia/wikipedia_en_physics_mini_2026-10.zim
curl -fL --retry 2 -o knowledge/wikipedia_en_top_mini_2026-09.zim https://download.kiwix.org/zim/wikipedia/wikipedia_en_top_mini_2026-09.zim
echo 'b7c409786d17cbaee9fb8d8baa9d7f9210747240d482cd98ba4b518796ff710c  knowledge/wikipedia_en_physics_mini_2026-10.zim' | shasum -a 256 -c -
echo '9e75b5f03b4ff61864772d811bd9715c9cdc27a429229abb779aaa3cc3aa8e05  knowledge/wikipedia_en_top_mini_2026-09.zim' | shasum -a 256 -c -
```

Both checks should print `OK`. Git ignores these files. If Kiwix has removed an edition from its server, its publisher checksums are in the [physics](https://download.kiwix.org/zim/wikipedia/wikipedia_en_physics_mini_2026-10.zim.meta4) and [top articles](https://download.kiwix.org/zim/wikipedia/wikipedia_en_top_mini_2026-09.zim.meta4) metalink files, so you can check a copy from a mirror.

## How chat uses it

With an edition switched on and Local tools on, a question about a topic can fetch a matching article before the model answers. For other messages the model can ask for a search itself. Every search appears in the transcript, and the model gets the numbered passages it found. To ask for a lookup explicitly, say "use Wikipedia".

The buttons under an answer open each article in a plain-text reader, with the edition, the credit and a link to the original Wikipedia page. The model can misread a passage, so open the cited article to check an answer.

Switch an edition off, or turn Local tools off, to stop lookups. If an edition can't be read, your question stays in the message box so you can try again. Each edition can be removed from the library on its own.

## How the reader works

The reader is a JavaScript port of the MIT-licensed Rust [`zim`](https://github.com/dignifiedquire/zim) crate. It runs in its own worker and reads slices of the saved file, so it never loads a whole edition into memory. It reads zstd and uncompressed archives; older archives that use xz compression, written before about 2021, fail with an "Unsupported compression (xz/LZMA2)" error.

Title suggestions match the start of a title, ignoring case and accents. After an edition is saved, the reader goes through every article once and saves a compact full-text index beside it. On an M-series Mac that takes about 5 seconds and 6 MB for Physics, and 30 seconds and 29 MB for Top articles. You can use the edition while it indexes; until the index is ready, search matches titles only. Results are ranked by BM25 over the article text, with a bonus for title matches. The code is in [`src/zim/`](../src/zim/).

For comparison, opening the page with `?zimReader=libzim` switches to openZIM's libzim reader instead, which is licensed under GPL-3.0. The app never uses it unless you ask.
