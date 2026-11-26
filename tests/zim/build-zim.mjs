// Writes small ZIM archives for reader tests, so they run without a downloaded pack.
// Layout: header | MIME list | directory entries | path pointers | cluster pointers | clusters | MD5.
import {createHash} from 'node:crypto';
import * as zlib from 'node:zlib';

const enc=new TextEncoder();
const bytesOf=v=>v instanceof Uint8Array?v:enc.encode(v??'');
const compare=(a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b));
const key=e=>Buffer.concat([Buffer.from([e.ns.charCodeAt(0)]),Buffer.from(bytesOf(e.path))]);

// A zstd frame of raw (stored) blocks. Valid zstd without needing a compressor.
export function zstdStored(data,{contentSize=true}={}){
  const parts=[Buffer.from([0x28,0xb5,0x2f,0xfd])];
  if(contentSize){const h=Buffer.alloc(5);h[0]=0xa0;h.writeUInt32LE(data.length,1);parts.push(h);}
  // Single segment off: a window descriptor follows. Exponent 7 allows a 1 MiB window.
  else parts.push(Buffer.from([0x00,(20-10)<<3]));
  for(let at=0;;at+=0x20000){
    const chunk=data.subarray(at,at+0x20000),last=at+0x20000>=data.length;
    const header=(chunk.length<<3)|(last?1:0);
    parts.push(Buffer.from([header&0xff,header>>8&0xff,header>>16&0xff]),Buffer.from(chunk));
    if(last)break;
  }
  return Buffer.concat(parts);
}

function clusterBytes(blobs,{compression='none',extended=false,realZstd=false}){
  const width=extended?8:4,table=Buffer.alloc((blobs.length+1)*width);
  let offset=table.length;
  blobs.forEach((b,i)=>{extended?table.writeBigUInt64LE(BigInt(offset),i*width):table.writeUInt32LE(offset,i*width);offset+=b.length;});
  extended?table.writeBigUInt64LE(BigInt(offset),blobs.length*width):table.writeUInt32LE(offset,blobs.length*width);
  const body=Buffer.concat([table,...blobs.map(b=>Buffer.from(b))]);
  const code={none:1,xz:4,zstd:5,zlib:2}[compression];
  const info=Buffer.from([code|(extended?0x10:0)]);
  if(compression==='zstd')return Buffer.concat([info,realZstd&&zlib.zstdCompressSync?zlib.zstdCompressSync(body):zstdStored(body)]);
  if(compression==='xz')return Buffer.concat([info,Buffer.from([0xfd,0x37,0x7a,0x58,0x5a,0x00])]);
  return Buffer.concat([info,body]);
}

// entries: [{ns, path, title?, mime?, content?, cluster?, redirect?: 'ns/path'}]
// clusters: [{compression, extended}] for the content clusters, addressed by entry.cluster.
export function buildZim({major=6,minor=3,entries,clusters=[{compression:'zstd'}],mainPage=null,listing=true,titlePointerList=false,corrupt}={}){
  entries=entries.map(e=>({...e}));
  const front=e=>e.ns===(major===6&&minor>=1?'C':'A')&&(e.redirect||/^text\/html/.test(e.mime??'text/html'));
  clusters=clusters.map(c=>({...c,blobs:[]}));
  if(listing)entries.push({ns:'X',path:'listing/titleOrdered/v1',mime:'application/octet-stream+zimlisting',listing:true});
  entries.sort((a,b)=>compare(key(a),key(b)));
  const indexOf=new Map(entries.map((e,i)=>[e.ns+'/'+e.path,i]));
  const titleOrder=entries.map((e,i)=>({e,i})).filter(({e})=>front(e))
    .sort((a,b)=>compare(bytesOf(a.e.title||a.e.path),bytesOf(b.e.title||b.e.path))).map(({i})=>i);
  const mimes=[...new Set(entries.filter(e=>!e.redirect).map(e=>e.mime??'text/html'))];
  const listingCluster=clusters.length;
  if(listing)clusters.push({compression:'none',blobs:[]});
  for(const e of entries){
    if(e.redirect)continue;
    const c=e.listing?listingCluster:e.cluster??0;
    const data=e.listing?Buffer.from(Uint32Array.from(titleOrder).buffer):Buffer.from(bytesOf(e.content));
    e.target=[c,clusters[c].blobs.push(data)-1];
  }
  const dirents=entries.map(e=>{
    const head=Buffer.alloc(e.redirect?12:16);
    head.writeUInt16LE(e.redirect?0xffff:mimes.indexOf(e.mime??'text/html'),0);
    head[3]=e.ns.charCodeAt(0);
    if(e.redirect){
      if(!indexOf.has(e.redirect)&&typeof e.redirectIndex!=='number')throw Error('Unknown redirect target '+e.redirect);
      head.writeUInt32LE(e.redirectIndex??indexOf.get(e.redirect),8);
    }else{head.writeUInt32LE(e.target[0],8);head.writeUInt32LE(e.target[1],12);}
    return Buffer.concat([head,Buffer.from(bytesOf(e.path)),Buffer.from([0]),Buffer.from(bytesOf(e.title??'')),Buffer.from([0])]);
  });
  const mimeList=Buffer.concat([...mimes.map(m=>Buffer.concat([Buffer.from(m),Buffer.from([0])])),Buffer.from([0])]);
  const clusterData=clusters.map(c=>clusterBytes(c.blobs,c));
  let pos=80+mimeList.length;
  const direntPos=dirents.map(d=>{const p=pos;pos+=d.length;return p;});
  const urlPtrPos=pos;pos+=entries.length*8;
  const titlePtrPos=titlePointerList?pos:null;if(titlePointerList)pos+=titleOrder.length*4;
  const clusterPtrPos=pos;pos+=clusters.length*8;
  const clusterPos=clusterData.map(c=>{const p=pos;pos+=c.length;return p;});
  const checksumPos=pos;
  const header=Buffer.alloc(80);
  header.writeUInt32LE(72173914,0);header.writeUInt16LE(major,4);header.writeUInt16LE(minor,6);
  Buffer.from('0123456789abcdef').copy(header,8);
  header.writeUInt32LE(entries.length,24);header.writeUInt32LE(clusters.length,28);
  header.writeBigUInt64LE(BigInt(urlPtrPos),32);
  header.writeBigUInt64LE(titlePtrPos===null?0xffffffffffffffffn:BigInt(titlePtrPos),40);
  header.writeBigUInt64LE(BigInt(clusterPtrPos),48);header.writeBigUInt64LE(80n,56);
  header.writeUInt32LE(mainPage===null?0xffffffff:indexOf.get(mainPage),64);header.writeUInt32LE(0xffffffff,68);
  header.writeBigUInt64LE(BigInt(checksumPos),72);
  const u64s=values=>{const b=Buffer.alloc(values.length*8);values.forEach((v,i)=>b.writeBigUInt64LE(BigInt(v),i*8));return b;};
  const parts=[header,mimeList,...dirents,u64s(direntPos)];
  if(titlePointerList)parts.push(Buffer.from(Uint32Array.from(titleOrder).buffer));
  parts.push(u64s(clusterPos),...clusterData);
  let body=Buffer.concat(parts);
  corrupt?.(body);
  return new Uint8Array(Buffer.concat([body,createHash('md5').update(body).digest()]));
}
