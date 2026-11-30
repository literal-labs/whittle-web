// Reader and worker tests against the pinned Wikipedia packs in knowledge/. Each pack's tests are
// skipped, with a message, when the file is absent; docs/offline-wikipedia.md shows how to download them.
// Expected hashes were taken from libzim, used only as a test oracle.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,openAsBlob} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {packs} from '../../src/wikipedia/wikipedia.mjs';
import {ZimArchive,blobSource} from '../../src/zim/zim-reader.mjs';
import {suggest} from '../../src/zim/zim-suggest.mjs';
import {FullTextIndex,buildFullTextIndex} from '../../src/zim/zim-fulltext.mjs';
import {bytesSource} from '../../src/zim/zim-reader.mjs';

const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const expected={
  physics:{entries:95251,clusters:160,articles:88753,title:'Physics by Wikipedia',
    main:{size:23530,sha256:'874ae0d804f50525a301ba6a8acbd1891a6634a1a663b24913b8af3cbc9893f0'},
    articles_:{
      Total_internal_reflection:{size:17071,sha256:'00661863b0fd4d7218eeb4f7dfcb3601b1e3fc522450a5195fc14255e196fd57'},
      'Schrödinger_equation':{size:51714,sha256:'456b5e00a9fbf13330bb6d32cb8cb85e8fd32e136568dc66ccae6f31f483d6be'}},
    redirect:['Total_Internal_Reflection','Total_internal_reflection'],suggest:['total internal reflection','Total internal reflection'],
    fullText:{documents:21782,first:{'total internal reflection':'Total_internal_reflection',collision:'Collision',
      // Body text only: no title holds these words.
      'phenomenon light completely reflected beyond critical angle':'Total_internal_reflection',
      'state zero electrical resistance some materials low temperature':'Superconductivity'}}},
  top:{entries:705601,clusters:null,articles:703608,title:'Best of Wikipedia',
    main:{size:24536,sha256:'53554b06a95f644073ef61a4b929e11c7f521e81cdb1eada85e4386f77095dd9'},
    articles_:{Jane_Austen:{size:24863,sha256:'64cee5df2163197e759f5aaeec5daf44266a7d25844c9c2bd7793eef8cb4feaf'}},
    redirect:null,suggest:['jane austen','Jane Austen'],
    fullText:{documents:50001,first:{'jane austen':'Jane_Austen','harry potter chamber secrets':'Harry_Potter_and_the_Chamber_of_Secrets',
      'beatles album recorded emi studios zebra crossing cover':'Abbey_Road','novel by jane austen elizabeth bennet':'Pride_and_Prejudice'}}}
};

// The worker module expects a dedicated worker global; give it a minimal one.
globalThis.self??=globalThis;
async function workerClient(){
  await import('../../src/zim/zim-worker.mjs');
  const handler=self.onmessage;
  return message=>new Promise(resolve=>handler({data:message,ports:[{postMessage:resolve}]}));
}

for(const pack of packs){
  const file=fileURLToPath(new URL('../../knowledge/'+pack.name,import.meta.url)),want=expected[pack.id];
  const skip=!existsSync(file)&&'knowledge/'+pack.name+' is not downloaded (see docs/offline-wikipedia.md)';
  test(pack.title+' pack: header, main page, articles and redirects',{skip},async()=>{
    const z=await ZimArchive.open(blobSource(await openAsBlob(file)));
    assert.equal(z.size,pack.bytes);
    assert.equal(z.entryCount,want.entries);
    if(want.clusters)assert.equal(z.header.clusterCount,want.clusters);
    assert.equal(new TextDecoder().decode(await z.metadata('Title')),want.title);
    const main=await z.mainPage(),content=await z.content(main);
    assert.equal(main.mimetype,'text/html');assert.equal(content.length,want.main.size);assert.equal(sha256(content),want.main.sha256);
    for(const [path,{size,sha256:hash}] of Object.entries(want.articles_)){
      const entry=await z.entryByPath(path),bytes=await z.content(entry);
      assert.equal(bytes.length,size);assert.equal(sha256(bytes),hash);
    }
    if(want.redirect){
      const entry=await z.entryByPath(want.redirect[0]);
      assert.equal(entry.kind,'redirect');assert.equal((await z.resolve(entry)).path,want.redirect[1]);
    }
    assert.equal((await z.articleListByTitle()).length,want.articles);
    const [query,title]=want.suggest;
    assert.equal((await suggest(z,query,5))[0].title,title);
    // Opening and a few lookups must not read more than a sliver of the pack.
    assert.ok(z.store.stats.bytes<pack.bytes/10,'read '+z.store.stats.bytes+' bytes');
  });
  test(pack.title+' pack: full-text index finds articles by their text',{skip},async()=>{
    const z=await ZimArchive.open(blobSource(await openAsBlob(file)));
    const index=await FullTextIndex.open(bytesSource(await buildFullTextIndex(z)),z);
    assert.equal(index.docCount,want.fullText.documents);
    for(const [query,path] of Object.entries(want.fullText.first)){
      const [first]=await index.search(query,{numResults:3});
      assert.equal(first.path,path,query);
      assert.ok(first.snippet.length>40&&first.snippet.length<=242&&!/[<>]/.test(first.snippet),first.snippet);
    }
  });
  test(pack.title+' pack: worker protocol matches libzim-wasm',{skip},async()=>{
    const ask=await workerClient();
    assert.equal(await ask({action:'init',files:[await openAsBlob(file)]}),'runtime initialized');
    const [path,{size,sha256:hash}]=Object.entries(want.articles_)[0];
    const entry=await ask({action:'getEntryByPath',path,follow:true});
    assert.equal(entry.mimetype,'text/html');assert.equal(entry.isRedirect,false);assert.equal(entry.content.length,size);assert.equal(sha256(entry.content),hash);
    if(want.redirect){
      assert.deepEqual(await ask({action:'getEntryByPath',path:want.redirect[0],follow:false}),{content:new Uint8Array(0),isRedirect:true,redirectPath:want.redirect[1]});
      const followed=await ask({action:'getEntryByPath',path:want.redirect[0],follow:true});
      assert.equal(followed.isRedirect,true);assert.equal(followed.path,want.redirect[1]);
    }
    assert.deepEqual(await ask({action:'getEntryByPath',path:'no_such_article_here',follow:true}),{content:new Uint8Array(0),mimetype:'unknown',isRedirect:false});
    const {suggestions}=await ask({action:'suggest',text:want.suggest[0],numResults:5});
    assert.equal(suggestions[0].title,want.suggest[1]);
    const search=await ask({action:'searchWithSnippets',text:want.suggest[0],numResults:3});
    assert.equal(search.fullText,false);assert.equal(search.results[0].title,want.suggest[1]);
    assert.equal(await ask({action:'getArticleCount'}),want.articles);
    assert.equal(await ask({action:'nope'}),'invalid action');
  });
}

test('physics pack: MD5 checksum verifies',{skip:!existsSync(fileURLToPath(new URL('../../knowledge/'+packs[0].name,import.meta.url)))&&'physics pack is not downloaded'},async()=>{
  const z=await ZimArchive.open(blobSource(await openAsBlob(fileURLToPath(new URL('../../knowledge/'+packs[0].name,import.meta.url)))));
  assert.equal(await z.verifyChecksum(),true);
});
