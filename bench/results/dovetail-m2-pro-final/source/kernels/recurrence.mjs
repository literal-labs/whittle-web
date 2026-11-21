// The session owns its memory. A benchmark session cannot overwrite live chat state.
export class WasmRecurrence {
  constructor(module, layers) {
    const {exports}=new WebAssembly.Instance(module);
    const base=Number(exports.__heap_base);
    this.stepKernel=exports.delta_step;
    this.scratch=base;
    this.states=base+4*128*4;
    const end=this.states+layers*32*128*128*4;
    exports.memory.grow(Math.max(0,Math.ceil((end-exports.memory.buffer.byteLength)/65536)));
    this.buffer=exports.memory.buffer;
    this.io=new Float32Array(this.buffer,this.scratch,4*128);
  }
  step(layer,head,q,k,v,decay,beta,out) {
    const p=this.scratch;
    this.io.set(q);this.io.set(k,128);this.io.set(v,256);
    const state=this.states+(layer*32+head)*128*128*4;
    this.stepKernel(state,p,p+512,p+1024,decay,beta,p+1536);
    out.set(this.io.subarray(384));
  }
}

export class WasmCodec {
  constructor(module,weights,signs,rotation,maxWidth) {
    const {exports}=new WebAssembly.Instance(module);
    this.exports=exports;this.rotation=rotation;
    this.weights=new Map();
    let cursor=Number(exports.__heap_base);
    const reserve=bytes=>{const start=cursor;cursor+=bytes;return start;};
    this.signs=reserve(signs.byteLength);
    this.x=reserve(maxWidth*4);this.bits=reserve(maxWidth);
    const maxRows=Math.max(...Array.from(weights.values(), w=>w.scale.length));
    this.dots=reserve(maxRows*4);this.out=reserve(maxRows*4);
    for(const [name,w] of weights)this.weights.set(name,reserve(w.scale.byteLength));
    exports.memory.grow(Math.max(0,Math.ceil((cursor-exports.memory.buffer.byteLength)/65536)));
    this.memory=exports.memory.buffer;
    new Float32Array(this.memory,this.signs,signs.length).set(signs);
    for(const [name,w] of weights)new Float32Array(this.memory,this.weights.get(name),w.scale.length).set(w.scale);
  }
  encode(row,target) {
    new Float32Array(this.memory,this.x,row.length).set(row);
    const scale=this.exports.encode(this.x,this.signs,this.bits,row.length,this.rotation);
    target.set(new Uint32Array(this.memory,this.bits,row.length/4));return scale;
  }
  dequant(name,dots,unit) {
    new Int32Array(this.memory,this.dots,dots.length).set(dots);
    this.exports.dequant(this.dots,this.weights.get(name),this.out,dots.length,unit);
    return new Float32Array(this.memory,this.out,dots.length).slice();
  }
}
