// Settings from a page that hosts the app, given as JSON in
// <script type="application/json" id="whittle-config">. Every key is optional:
//   checkpointUrl  where to download the model from (default: beside the app)
//   knowledgeUrl   folder holding the Wikipedia archives, ending in / (default: beside the app)
//   hosted         true when another page hosts the app: that page brings its own
//                  offline cache, so the app registers no service worker
//   wikipedia      false to leave offline Wikipedia out (default: on)
// Workers have no document, so they see the defaults; only the page downloads.
const element=globalThis.document?.getElementById('whittle-config');
export const hostConfig=element?JSON.parse(element.textContent):{};
