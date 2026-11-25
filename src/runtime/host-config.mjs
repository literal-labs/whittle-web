// Settings from a page that hosts the app, given as JSON in
// <script type="application/json" id="whittle-config">. Every key is optional:
//   checkpointUrl  where to download the model from (default: beside the app)
//   knowledgeUrl   folder holding the Wikipedia archives, ending in / (default: beside the app)
// Workers have no document, so they see the defaults; only the page downloads.
const element=globalThis.document?.getElementById('whittle-config');
export const hostConfig=element?JSON.parse(element.textContent):{};
