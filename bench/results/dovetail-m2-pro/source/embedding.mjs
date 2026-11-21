import {bf16} from './projection.mjs';

// Reconstruct the published BF16 table in the native trainer's accumulation order.
// Each product is exact in binary64; the Float32Array store rounds the accumulation.
export function ternaryEmbeddingReader(file, masks, scales, width, signs) {
  const rot = Math.fround(1 / Math.fround(Math.sqrt(512)));
  const parity = new Uint8Array(512);
  for (let i=1;i<512;i++) parity[i] = parity[i>>>1] ^ (i&1);
  const matrix = new Float32Array(512*512);
  for (let k=0;k<512;k++)
    for (let j=0;j<512;j++) matrix[k*512+j] = (parity[k&j] ? -rot : rot)*signs[j];
  return async id => {
    const maskOffset = masks.offset+id*width/4;
    const scaleOffset = scales.offset+id*width/32;
    const [maskBytes,scaleBytes] = await Promise.all([
      file.slice(maskOffset,maskOffset+width/4).arrayBuffer(),
      file.slice(scaleOffset,scaleOffset+width/32).arrayBuffer(),
    ]);
    const pn = new Uint32Array(maskBytes), g = new Float32Array(scaleBytes);
    const row = new Float32Array(width);
    for (let base=0;base<width;base+=512) {
      for (let k=0;k<512;k++) {
        const i=base+k, word=(i>>>5)*2, bit=i&31;
        const y=(((pn[word]>>>bit)&1)-((pn[word+1]>>>bit)&1))*g[i>>>7];
        if (y) for (let j=0;j<512;j++) row[base+j]+=y*matrix[k*512+j];
      }
      for (let j=0;j<512;j++) row[base+j]=bf16(row[base+j]);
    }
    return row;
  };
}
