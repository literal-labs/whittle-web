// Settings from a page that hosts the app, given as JSON in
// <script type="application/json" id="whittle-config">. Every key is optional:
//   checkpointUrl  where to download the model from (default: beside the app)
//   knowledgeUrl   folder holding the Wikipedia archives, ending in / (default: beside the app)
//   hosted         true when another page hosts the app: that page brings its own
//                  offline cache, so the app registers no service worker
//   wikipedia      false to leave offline Wikipedia out (default: on)
//   packUrls       { [pack id]: URL } for each Wikipedia edition, instead of knowledgeUrl
//   libzim         false: the page doesn't serve libzim, so ?zimReader=libzim does nothing
//   links          { release, ios, macos }: where the footer's links go; one without a
//                  URL isn't shown
//   unavailable    a message: the page found this device can't run the model (and says
//                  so itself), so the download and file controls stay disabled
// Workers have no document, so they see the defaults; only the page downloads.
const element=globalThis.document?.getElementById('whittle-config');
export const hostConfig=element?JSON.parse(element.textContent):{};
