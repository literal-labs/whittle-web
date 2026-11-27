// Full-text index tests on small synthetic archives, so they run without a downloaded pack.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildZim} from './build-zim.mjs';
import {ZimArchive,ZimError,bytesSource} from '../../src/zim/zim-reader.mjs';
import {FullTextIndex,buildFullTextIndex,articleText,terms,stem,snippet} from '../../src/zim/zim-fulltext.mjs';

const page=(title,body)=>'<html><head><title>'+title+'</title><style>p{color:red}</style><script>var x="hidden";</script></head><body>'+
  '<h1>'+title+'</h1><div id="mw-content-text" class="mw-body-content"><div class="mw-parser-output">'+body+'</div></div>'+
  '<div class="zim-footer">This article is issued from Wikipedia.</div></body></html>';
const article=(path,title,body,cluster=0)=>({ns:'C',path,title,content:page(title,body),cluster});
const entries=[
  article('Abbey_Road','Abbey Road','<p>Abbey Road is the eleventh studio album by the English rock band the Beatles.<sup class="mw-ref reference"><a>[1]</a></sup> It was recorded at EMI Studios in London.</p>'),
  article('The_Beatles','The Beatles','<p>The Beatles were an English rock band formed in Liverpool. Their albums include Abbey Road and Revolver.</p><p>The band &amp; its members wrote songs.</p>'),
  article('Revolver','Revolver (album)','<p>Revolver is a studio album by the Beatles, released in 1966.</p>',1),
  article('Total_internal_reflection','Total internal reflection','<p>Total internal reflection occurs when light meets a boundary beyond the critical angle.</p><table><tr><td>Refractive indices</td></tr></table>',1),
  article('Refraction','Refraction','<p>Refraction is the change in direction of a wave passing from one medium to another. The refractive index measures it.</p>',1),
  article('Liverpool','Liverpool','<p>Liverpool is a city in north-west England with many studios and parks.</p>'),
  {ns:'C',path:'Beatles',title:'Beatles',redirect:'C/The_Beatles'},
  {ns:'C',path:'style.css',mime:'text/css',content:'p{}',cluster:0},
  {ns:'M',path:'Title',mime:'text/plain',content:'Test',cluster:0}
];
const zim=()=>buildZim({entries,clusters:[{compression:'zstd'},{compression:'zstd'}]});
async function fixture(){
  const archive=await ZimArchive.open(bytesSource(zim()));
  const bytes=await buildFullTextIndex(archive);
  return {archive,bytes,index:await FullTextIndex.open(bytesSource(bytes),archive)};
}

test('extracts article text without markup, styles, scripts, reference markers or the footer',()=>{
  const text=articleText(entries[0].content);
  assert.match(text,/^Abbey Road is the eleventh studio album/);
  assert.doesNotMatch(text,/\[1\]|color|hidden|issued from|</);
  assert.equal(articleText(entries[1].content).split('\n')[1],'The band & its members wrote songs.');
});

test('folds case and accents and stems plurals only',()=>{
  assert.deepEqual(terms('Schrödinger’s Équations, ÉTUDES'),['schrodinger','equation','etude']);
  assert.deepEqual(['particles','studies','boxes','gas','physics','bus','days','organization'].map(stem),['particle','study','box','gas','physic','bus','day','organization']);
  assert.deepEqual(terms("Don't stop 1966"),['dont','stop','1966']);
});

test('finds articles by body text, ranks the named article first and returns plain-text snippets',async()=>{
  const {index}=await fixture();
  assert.equal(index.docCount,6);
  // Only in the body of Abbey Road.
  const [first]=await index.search('eleventh album emi',{numResults:3});
  assert.equal(first.path,'Abbey_Road');
  assert.match(first.snippet,/eleventh studio album/);assert.doesNotMatch(first.snippet,/<|\[1\]/);
  // Three articles mention the band; the one titled by the query comes first.
  assert.equal((await index.search('the beatles',{numResults:2}))[0].path,'The_Beatles');
  assert.equal((await index.search('beatles abbey road'))[0].path,'Abbey_Road');
  // Plural query, singular text; title words reach the article even when the body lacks them.
  assert.equal((await index.search('refractive index'))[0].path,'Refraction');
  assert.equal((await index.search('reflections'))[0].path,'Total_internal_reflection');
  assert.deepEqual(await index.search('zzzz nothing'),[]);
  assert.deepEqual(await index.search('   '),[]);
});

test('cuts snippets around the densest run of query terms',()=>{
  const text='Intro sentence here. '+'Filler words go on. '.repeat(30)+'The critical angle decides total internal reflection. '+'More filler. '.repeat(30);
  const s=snippet(text,terms('critical angle reflection'));
  assert.match(s,/^…?The critical angle decides total internal reflection\./);
  assert.ok(s.length<=242,s.length);
  assert.equal(snippet('',['x']),'');
});

test('rejects an index from another archive and corrupt indexes',async()=>{
  const {bytes}=await fixture();
  const other=await ZimArchive.open(bytesSource(buildZim({entries,clusters:[{compression:'zstd'},{compression:'zstd'}],corrupt:b=>b.write('fedcba9876543210',8)})));
  await assert.rejects(FullTextIndex.open(bytesSource(bytes),other),/different archive/);
  const bad=bytes.slice();bad[0]^=1;
  await assert.rejects(FullTextIndex.open(bytesSource(bad)),ZimError);
  await assert.rejects(FullTextIndex.open(bytesSource(bytes.slice(0,20))),ZimError);
});

test('the worker searches titles until the index is built, then article text with snippets',async()=>{
  globalThis.self??=globalThis;
  await import('../../src/zim/zim-worker.mjs');
  const handler=self.onmessage;
  const ask=(data,progress=[])=>new Promise(resolve=>handler({data,ports:[{postMessage:m=>m?.progress?progress.push(m.progress):resolve(m)}]}));
  assert.equal(await ask({action:'init',files:[new Blob([zim()])],fullText:{type:'index',directory:'x',name:'missing'}}),'runtime initialized');
  let reply=await ask({action:'searchWithSnippets',text:'eleventh album',numResults:3});
  assert.equal(reply.fullText,false);
  const progress=[];
  const built=await ask({action:'buildFullText'},progress),{bytes}=await fixture();
  assert.deepEqual(built,{documents:6,terms:built.terms,bytes:bytes.length});assert.ok(built.terms>40);
  assert.deepEqual(progress.at(-1),[6,6]);
  reply=await ask({action:'searchWithSnippets',text:'eleventh album',numResults:3});
  assert.equal(reply.fullText,true);assert.equal(reply.results[0].path,'Abbey_Road');assert.match(reply.results[0].snippet,/eleventh/);
  reply=await ask({action:'search',text:'eleventh album',numResults:3});
  assert.equal(reply.results[0].snippet,null);
  // An index that is already open is kept.
  assert.equal((await ask({action:'buildFullText',ifMissing:true},progress)).documents,6);
  assert.match((await ask({action:'init',fullText:{type:'nope'},files:[new Blob([zim()])]})).error,/Unknown full-text provider/);
});
