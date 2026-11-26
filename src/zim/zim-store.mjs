// Random access to a ZIM archive's bytes without loading the file.
// Ported in part from store.rs in the Rust crate zim by Friedel Ziegelmayer and Andrew Chin,
// MIT/Apache-2.0, https://github.com/dignifiedquire/zim at 82b897e479254601efdabc0f37c1cb9e7e20f7d3
// (v0.5.0). The crate maps the file; here every read is a bounded slice of a Blob, an OPFS
// FileSystemSyncAccessHandle or an in-memory buffer, with a small page cache for the many tiny
// reads a binary search over directory entries makes.

// A File or Blob. Each read is a slice, so the archive is never read whole.
export function blobSource(blob){
  return {size:blob.size,async read(offset,length){return new Uint8Array(await blob.slice(offset,offset+length).arrayBuffer());}};
}

// An OPFS FileSystemSyncAccessHandle, only available inside a dedicated worker. Reads are
// synchronous, which avoids an async Blob read per directory entry.
export function syncHandleSource(handle){
  const size=handle.getSize();
  return {size,read(offset,length){
    const out=new Uint8Array(length),read=handle.read(out,{at:offset});
    if(read!==length)throw new ZimError('Short read from the archive');
    return out;
  },close(){handle.close();}};
}

// Whole bytes in memory, for tests and small synthetic archives.
export function bytesSource(bytes){
  return {size:bytes.length,read(offset,length){return bytes.slice(offset,offset+length);}};
}

export class ZimError extends Error{constructor(message){super(message);this.name='ZimError';}}

// Small reads go through fixed-size pages kept in an LRU. Large reads (cluster payloads) bypass
// the cache so a single article never evicts the pointer lists and directory entries every
// lookup touches.
export class PagedStore{
  constructor(source,{pageSize=16384,pages=512}={}){
    this.source=source;this.size=source.size;this.pageSize=pageSize;this.maxPages=pages;
    this.pages=new Map();this.pending=new Map();this.stats={reads:0,bytes:0,pageHits:0,pageMisses:0};
  }
  async raw(offset,length){
    this.stats.reads++;this.stats.bytes+=length;
    return this.source.read(offset,length);
  }
  async page(n){
    const hit=this.pages.get(n);
    if(hit){this.pages.delete(n);this.pages.set(n,hit);this.stats.pageHits++;return hit;}
    let wait=this.pending.get(n);
    if(!wait){
      this.stats.pageMisses++;
      const start=n*this.pageSize;
      wait=Promise.resolve(this.raw(start,Math.min(this.pageSize,this.size-start))).then(bytes=>{
        this.pending.delete(n);this.pages.set(n,bytes);
        while(this.pages.size>this.maxPages)this.pages.delete(this.pages.keys().next().value);
        return bytes;
      },error=>{this.pending.delete(n);throw error;});
      this.pending.set(n,wait);
    }
    return wait;
  }
  // Exactly `length` bytes at `offset`, or an error past the end of the archive.
  async slice(offset,length){
    if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||offset<0||length<0||offset+length>this.size)
      throw new ZimError('Out of bounds read at '+offset+' (+'+length+') in an archive of '+this.size+' bytes');
    if(!length)return new Uint8Array(0);
    if(length>this.pageSize*2)return this.raw(offset,length);
    const first=Math.floor(offset/this.pageSize),last=Math.floor((offset+length-1)/this.pageSize);
    if(first===last){const p=await this.page(first),at=offset-first*this.pageSize;return p.subarray(at,at+length);}
    const out=new Uint8Array(length);
    for(let n=first;n<=last;n++){
      const p=await this.page(n),start=n*this.pageSize;
      const from=Math.max(offset,start),to=Math.min(offset+length,start+p.length);
      out.set(p.subarray(from-start,to-start),from-offset);
    }
    return out;
  }
  // Up to `length` bytes, stopping at the end of the archive, for structures whose size is only
  // known once parsed.
  async sliceUpTo(offset,length){
    if(offset>this.size)throw new ZimError('Out of bounds read at '+offset);
    return this.slice(offset,Math.min(length,this.size-offset));
  }
  close(){this.pages.clear();this.source.close?.();}
}

const view=bytes=>new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
export const u16=(bytes,at)=>view(bytes).getUint16(at,true);
export const u32=(bytes,at)=>view(bytes).getUint32(at,true);
// Offsets are 64-bit in the format. JavaScript numbers address 8 PiB exactly, far beyond any
// archive, so anything larger is corruption.
export function u64(bytes,at){
  const d=view(bytes),lo=d.getUint32(at,true),hi=d.getUint32(at+4,true);
  if(hi===0xffffffff&&lo===0xffffffff)return Infinity;
  if(hi>=0x200000)throw new ZimError('64-bit offset exceeds the addressable range');
  return hi*0x100000000+lo;
}
