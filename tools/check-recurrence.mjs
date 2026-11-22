// Run with Node 22+. Compare every state word after 256 deterministic updates.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {deltaStep} from '../src/runtime/forward.mjs';
import {WasmRecurrence} from '../kernels/recurrence.mjs';
const module=await WebAssembly.compile(await readFile(new URL('../kernels/recurrence.wasm',import.meta.url)));
const wasm=new WasmRecurrence(module,1);
const ref=new Float32Array(128*128), actual=new Float32Array(wasm.buffer,wasm.states,ref.length);
let seed=1;
const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/2**32-.5;};
const vector=()=>Float32Array.from({length:128},random);
const refOut=new Float32Array(128), wasmOut=new Float32Array(128);
let refMs=0,wasmMs=0;
for(let i=0;i<256;i++){
  const q=vector(),k=vector(),v=vector(),decay=Math.fround(.9+random()*.1),beta=Math.fround(.5+random()*.3);
  refOut.fill(0);
  let t=performance.now();
  deltaStep(ref,q,k,v,decay,beta,refOut);refMs+=performance.now()-t;
  t=performance.now();
  wasm.step(0,0,q,k,v,decay,beta,wasmOut);wasmMs+=performance.now()-t;
  assert.deepEqual(wasmOut,refOut);assert.deepEqual(actual,ref);
}
console.log(JSON.stringify({steps:256,equalStateWords:256*ref.length,equalOutputWords:256*128,refMs,wasmMs}));
