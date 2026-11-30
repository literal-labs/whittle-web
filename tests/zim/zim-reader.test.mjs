// Reader tests on synthetic archives. They need no download and run in CI with `make test`.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {buildZim} from './build-zim.mjs';
import {ZimArchive,ZimError,ZimUnsupportedError,bytesSource,parseClusterInfo,parseBlobList,compressionFrom,Compression} from '../../src/zim/zim-reader.mjs';
import {suggest,searchTitles} from '../../src/zim/zim-suggest.mjs';
import {Md5,hex} from '../../src/zim/md5.mjs';

const text=bytes=>new TextDecoder().decode(bytes);
const open=(bytes,options)=>ZimArchive.open(bytesSource(bytes),options);
const html=(path,title,content,cluster=0)=>({ns:'C',path,title,content:content??'<p>'+path+'</p>',cluster});

const physics=[
  html('index','Main Page','<h1>Main</h1>'),
  html('Optics','Optics','<p>Light.</p>'),
  html('Total_internal_reflection','Total internal reflection','<p>TIR</p>',1),
  html('Total_internal_reflection_fluorescence','Total internal reflection fluorescence',undefined,1),
  html('Schrödinger_equation','Schrödinger equation','<p>wave</p>'),
  html('Ampère','Ampère'),
  html('Zeta','Zeta'),
  {ns:'C',path:'Total_Internal_Reflection',title:'Total Internal Reflection',redirect:'C/Total_internal_reflection'},
  {ns:'C',path:'TIR',title:'TIR',redirect:'C/Total_Internal_Reflection'},
  {ns:'C',path:'style.css',mime:'text/css',content:'p{}',cluster:0},
  {ns:'M',path:'Title',mime:'text/plain',content:'Physics test',cluster:0},
  {ns:'M',path:'Language',mime:'text/plain',content:'eng',cluster:0},
  {ns:'W',path:'mainPage',redirect:'C/index'}
];

test('opens a 6.3 archive and reads header, metadata and the main page',async()=>{
  const z=await open(buildZim({entries:physics,clusters:[{compression:'zstd'},{compression:'none'}]}));
  assert.equal(z.header.versionMajor,6);assert.equal(z.header.versionMinor,3);
  assert.equal(z.newNamespaceScheme,true);
  assert.deepEqual(await z.metadataKeys(),['Language','Title']);
  assert.equal(text(await z.metadata('Title')),'Physics test');
  const main=await z.mainPage();
  assert.equal(main.path,'index');assert.equal(text(await z.content(main)),'<h1>Main</h1>');
  assert.equal(await z.verifyChecksum(),true);
});

test('looks up paths by binary search, follows redirect chains and maps namespaces like the ZIM reference library',async()=>{
  const z=await open(buildZim({entries:physics,clusters:[{compression:'zstd'},{compression:'none',extended:true}]}));
  for(const e of physics.filter(e=>!e.redirect)){
    const found=await z.getByPath(e.ns,e.path);
    assert.ok(found,e.ns+'/'+e.path);assert.equal(text(await z.content(found)),e.content);
  }
  assert.equal(await z.getByPath('C','total_internal_reflection'),null);
  assert.equal(await z.getByPath('C','Nope'),null);
  const tir=await z.entryByPath('TIR');
  assert.equal(tir.kind,'redirect');
  const resolved=await z.resolve(tir);
  assert.equal(resolved.path,'Total_internal_reflection');assert.equal(text(await z.content(resolved)),'<p>TIR</p>');
  // A leading one-character namespace is accepted once, as the ZIM reference library does on new-scheme archives.
  assert.equal((await z.entryByPath('A/Optics')).path,'Optics');
  assert.equal((await z.entryByPath('C/Optics')).path,'Optics');
  assert.equal(await z.entryByPath('C/C/Optics'),null);
  assert.equal(await z.entryByPath('Title'),null);
  assert.equal(z.pathOf(await z.getByPath('M','Title')),'Title');
  assert.equal((await z.entryByPath('Schrödinger_equation')).title,'Schrödinger equation');
});

test('reads the old namespace scheme (format 5)',async()=>{
  const entries=[
    {ns:'A',path:'Physics',title:'Physics',content:'<p>old</p>'},
    {ns:'A',path:'Optics',title:'Optics',content:'<p>optics</p>'},
    {ns:'A',path:'Light',title:'Light',redirect:'A/Optics'},
    {ns:'I',path:'logo.png',mime:'image/png',content:'PNG'},
    {ns:'M',path:'Title',mime:'text/plain',content:'Old'}
  ];
  const z=await open(buildZim({major:5,minor:0,entries,clusters:[{compression:'none'}],mainPage:'A/Physics',listing:false,titlePointerList:true}));
  assert.equal(z.newNamespaceScheme,false);
  assert.equal(text(await z.content(await z.mainPage())),'<p>old</p>');
  assert.equal((await z.entryByPath('A/Optics')).path,'Optics');
  assert.equal((await z.entryByPath('Optics')).path,'Optics');
  assert.equal(text(await z.content(await z.entryByPath('I/logo.png'))),'PNG');
  assert.equal(z.pathOf(await z.entryByPath('Light')),'A/Light');
  assert.equal(await z.articleListByTitle(),null);
  const listing=await z.entryListByTitle();
  assert.equal(listing.length,5);
  assert.deepEqual((await suggest(z,'li',5)).map(s=>s.path),['A/Light']);
  // Extended clusters are a version 6 feature.
  const bad=buildZim({major:5,minor:0,entries,clusters:[{compression:'none',extended:true}],listing:false});
  const old=await open(bad);
  await assert.rejects(old.content(await old.entryByPath('A/Physics')),/requires major version 6/);
});

test('decodes zstd clusters with and without a content size, and real zstd when Node has it',async()=>{
  const big='x'.repeat(300000)+'end';
  for(const clusters of [[{compression:'zstd'}],[{compression:'zstd',realZstd:true}],[{compression:'zstd',extended:true}]]){
    const z=await open(buildZim({entries:[html('Big','Big',big),html('Small','Small','s')],clusters}));
    assert.equal(text(await z.content(await z.entryByPath('Big'))),big);
    assert.equal(text(await z.content(await z.entryByPath('Small'))),'s');
  }
});

test('rejects xz clusters with a clear error and removed compressions as unsupported',async()=>{
  const z=await open(buildZim({entries:[html('A','A')],clusters:[{compression:'xz'}]}));
  const err=await z.content(await z.entryByPath('A')).catch(e=>e);
  assert.ok(err instanceof ZimUnsupportedError);
  assert.match(err.message,/Unsupported compression \(xz\/LZMA2\).*zstd/);
  assert.throws(()=>compressionFrom(2),ZimUnsupportedError);assert.throws(()=>compressionFrom(3),ZimUnsupportedError);
  assert.throws(()=>compressionFrom(6),/Unknown compression: 6/);
  assert.equal(compressionFrom(0),Compression.None);
});

test('parses cluster info and blob tables like the crate',()=>{
  assert.deepEqual(parseClusterInfo(0x01),{extended:false,compression:Compression.None});
  assert.deepEqual(parseClusterInfo(0x11),{extended:true,compression:Compression.None});
  assert.deepEqual(parseClusterInfo(0x15),{extended:true,compression:Compression.Zstd});
  assert.deepEqual(parseClusterInfo(0x14),{extended:true,compression:Compression.Lzma2});
  const u32=v=>new Uint8Array(Uint32Array.from(v).buffer),u64=v=>new Uint8Array(BigUint64Array.from(v.map(BigInt)).buffer);
  assert.deepEqual(parseBlobList(u32([4]),false),[4]);
  assert.deepEqual(parseBlobList(u64([24,27,31]),true),[24,27,31]);
  for(const bad of [0,1,2,3,6])assert.throws(()=>parseBlobList(u32([bad]),false),ZimError);
  for(const bad of [0,4,7,12,20])assert.throws(()=>parseBlobList(u64([bad]),true),ZimError);
  assert.throws(()=>parseBlobList(u32([12,20,16]),false),/malformed/);
  assert.throws(()=>parseBlobList(u32([0xfffffff0]),false),/malformed/);
});

test('rejects corrupt headers, loops and bad checksums without crashing',async()=>{
  const good=buildZim({entries:physics});
  const patch=(at,value,width=4)=>{const b=good.slice();const d=new DataView(b.buffer);width===8?d.setBigUint64(at,BigInt(value),true):width===2?d.setUint16(at,value,true):d.setUint32(at,value,true);return b;};
  await assert.rejects(open(patch(0,1234)),/magic/);
  await assert.rejects(open(patch(4,7,2)),/major version: 7/);
  await assert.rejects(open(patch(56,90,8)),/mimeListPos/);
  await assert.rejects(open(patch(72,100,8)),/checksumPos/);
  await assert.rejects(open(patch(28,1000)),/clusterCount exceeds|cluster pointer list/);
  await assert.rejects(open(good.slice(0,40)),/smaller than the header/);
  const flipped=good.slice();flipped[good.length-20]^=0xff;
  assert.equal(await (await open(flipped)).verifyChecksum(),false);
  const badText=good.slice();badText[80]=0xff;
  await assert.rejects(open(badText),ZimError);
  // A redirect to itself is a loop.
  const loop=await open(buildZim({entries:[html('A','A'),{ns:'C',path:'Loop',title:'Loop',redirect:'C/Loop'}]}));
  const self=await loop.entryByPath('Loop');
  assert.equal(self.redirectIndex,self.index);
  await assert.rejects(loop.resolve(self),/did not terminate/);
  const z=await open(good);
  await assert.rejects(z.entryAt(z.entryCount),/out of bounds/);
  await assert.rejects(z.cluster(z.header.clusterCount),/out of bounds/);
});

test('suggests titles case- and accent-insensitively with exact matches first',async()=>{
  const z=await open(buildZim({entries:physics}));
  const titles=async(q,n=5)=>(await suggest(z,q,n)).map(s=>s.title);
  assert.deepEqual(await titles('total internal'),['Total internal reflection','Total internal reflection fluorescence']);
  assert.deepEqual(await titles('TOTAL_INTERNAL_REFLECTION'),['Total internal reflection','Total internal reflection fluorescence']);
  assert.deepEqual(await titles('schrodinger'),['Schrödinger equation']);
  assert.deepEqual(await titles('SCHRÖDINGER EQ'),['Schrödinger equation']);
  assert.deepEqual(await titles('ampere'),['Ampère']);
  assert.deepEqual(await titles('tir'),['TIR']);
  assert.deepEqual(await titles(''),[]);
  assert.deepEqual(await titles('o',1),['Optics']);
  // CSS and metadata are not articles.
  assert.deepEqual(await titles('style'),[]);assert.deepEqual(await titles('Title'),[]);
});

test('title search backs off to shorter prefixes until a title covers every query word',async()=>{
  const z=await open(buildZim({entries:[
    html('Harry_Potter','Harry Potter'),html('Harry_Potter_and_the_Chamber_of_Secrets','Harry Potter and the Chamber of Secrets'),
    html('Harry_Potter_and_the_Goblet_of_Fire','Harry Potter and the Goblet of Fire'),html('Chamber_music','Chamber music'),
    html('World_War_I','World War I'),html('World_War_II','World War II'),
    {ns:'C',path:'World_War_Ii',title:'World War Ii',redirect:'C/World_War_II'}]}));
  const titles=async(q,n=3)=>(await searchTitles(z,q,n)).map(s=>s.title);
  assert.deepEqual(await titles('harry potter chamber secrets'),['Harry Potter and the Chamber of Secrets','Harry Potter','Harry Potter and the Goblet of Fire']);
  assert.deepEqual(await titles('Harry Potter and the Chamber of Secrets',1),['Harry Potter and the Chamber of Secrets']);
  assert.deepEqual(await titles('world war ii',1),['World War II']);
  assert.deepEqual((await suggest(z,'world war ii',5)).map(s=>s.path),['World_War_II']);
  assert.deepEqual(await titles('goblet'),[]);
  assert.deepEqual(await titles('  '),[]);
});

test('reads through the page cache without loading the whole archive',async()=>{
  const bytes=buildZim({entries:physics});
  let read=0;
  const source={size:bytes.length,read:async(o,l)=>{read+=l;return bytes.slice(o,o+l);}};
  const z=await ZimArchive.open(source,{pageSize:256,pages:4});
  await z.content(await z.entryByPath('Optics'));
  assert.ok(z.store.pages.size<=4);
  assert.ok(read>0);
});

test('MD5 matches node:crypto across chunk boundaries',()=>{
  const data=new Uint8Array(1000).map((_,i)=>i*7);
  for(const sizes of [[1000],[1,63,64,872],[55,1,8,936],[0,1000]]){
    const md5=new Md5();let at=0;for(const n of sizes){md5.update(data.subarray(at,at+n));at+=n;}
    assert.equal(hex(md5.digest()),createHash('md5').update(data).digest('hex'));
  }
  assert.equal(hex(new Md5().digest()),'d41d8cd98f00b204e9800998ecf8427e');
});
