// Loop detection for a reply being written: the length of a block at the end of `text`
// that repeats the block just before it, or 0. Only blocks of four or more words count, so
// lists, tables and short refrains are left alone.
export function repeatedTail(text,{min=24,max=600}={}){
  for(let size=min;size<=Math.min(max,text.length/2);size++){
    const block=text.slice(-size);
    if(block!==text.slice(-2*size,-size))continue;
    if((block.match(/\p{L}+/gu)?.length??0)>=4)return size;
  }
  return 0;
}
