# Embed Whittle in your page

You can put the Whittle chat inside a page of your own site, with your header and footer around it. This is how the [demo on literal-labs.ai](https://www.literal-labs.ai/demos/whittle/) works. If you only want the app on its own page, [Hosting](hosting.md) is enough.

There are two ways to do it.

## Option 1: a frame

Serve the app as described in [Hosting](hosting.md) and show its `index.html` in an `<iframe>` from the same origin. The app runs exactly as it does on its own page, with its own service worker and styles. It can't read settings from your page, so the model and Wikipedia downloads come from beside the app.

```html
<iframe src="/whittle/" title="Whittle chat" style="width: 100%; height: 900px; border: 0"></iframe>
```

## Option 2: inside your page

Your page takes the app's markup, styles and entry script, and passes settings in a JSON script tag.

1. Copy the files the app ships beside your page, so the app's relative URLs work. `node -e "import('./tools/app-files.mjs').then(async m => console.log((await m.appFiles('.')).join('\n')))"` prints the list.
2. Put the contents of the app's `<body>` from `index.html` into your page.
3. Load `style.css` and `assets/prosemirror.css`. They expect to style the whole page, so scope them to the element that holds the app if your own styles would clash.
4. Add the settings, then the entry script:

```html
<script type="application/json" id="whittle-config">
{
  "hosted": true,
  "checkpointUrl": "https://example.com/models/e3bf5b44/whittle-9b.whittlebin",
  "packUrls": {
    "physics": "https://example.com/wikipedia/wikipedia_en_physics_mini_2026-10.zim",
    "top": "https://example.com/wikipedia/wikipedia_en_top_mini_2026-09.zim"
  },
  "libzim": false,
  "links": {}
}
</script>
<script type="module" src="chat.mjs"></script>
```

The settings must be in the page before `chat.mjs` runs, because the app reads them once as it starts.

## Settings

Every key is optional. With none, the app behaves as it does on its own page. The source of truth is [`src/runtime/host-config.mjs`](../src/runtime/host-config.mjs).

| Key | Type | Default | What it does |
| --- | --- | --- | --- |
| `checkpointUrl` | URL | `./checkpoints/whittle-9b.whittlebin` | Where Download model fetches the model from. Another origin must allow CORS reads. |
| `knowledgeUrl` | URL ending in `/` | `./knowledge/` | The folder that holds both Wikipedia editions. |
| `packUrls` | `{ physics, top }` | none | A URL for each Wikipedia edition, used instead of `knowledgeUrl`. |
| `hosted` | boolean | `false` | Set `true` when your page provides the offline cache. The app then registers no service worker of its own. |
| `wikipedia` | boolean | `true` | Set `false` to hide offline Wikipedia everywhere in the app. |
| `libzim` | boolean | `true` | Set `false` if you don't serve the optional libzim reader, so its switch does nothing. |
| `links` | `{ release, ios, macos }` | none | Where the footer's links go. A link with no URL is hidden, and so is a group with none. |
| `unavailable` | string | none | Set it when your page has decided this device can't run the model and has said so itself. The app keeps its download and file controls switched off. |

The model and Wikipedia URLs are only fetched when someone asks for a download. The app checks the SHA-256 of every file it downloads against the value built into the app, so a URL must serve exactly the released file.

## Offline use when hosted

With `hosted: true`, the app leaves offline caching to you. To let people reopen it without a network, register a service worker on your page that caches every file from `tools/app-files.mjs`. The model and Wikipedia editions don't need caching: the app keeps them in the browser's private storage.

Without `hosted`, the app registers `offline-worker.mjs` itself. Its scope is the folder the app is served from.
