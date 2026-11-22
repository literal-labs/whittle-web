// The training-time activation code, including bf16 round-to-nearest-even.
const float = new Float32Array(1);
const bits = new Uint32Array(float.buffer);
const f32 = Math.fround;

export function bf16(x) {
  float[0] = x;
  bits[0] = (bits[0] + 0x7fff + ((bits[0] >>> 16) & 1)) & 0xffff0000;
  return float[0];
}

export function encodeActivation(x, signs, rotationScale) {
  const rotated = new Float32Array(x.length);
  let squares = 0;
  for (let base = 0; base < x.length; base += 512) {
    for (let j = 0; j < 512; j++) rotated[base + j] = bf16(x[base + j]) * signs[j];
    for (let half = 1; half < 512; half *= 2) {
      for (let j = base; j < base + 512; j += 2 * half) {
        for (let a = j; a < j + half; a++) {
          const b = rotated[a + half];
          rotated[a + half] = rotated[a] - b;
          rotated[a] += b;
        }
      }
    }
    for (let j = base; j < base + 512; j++) {
      rotated[j] = bf16(rotated[j] * rotationScale);
      squares = f32(squares + rotated[j] * rotated[j]);
    }
  }
  const scale = squares ? f32(f32(6 * f32(Math.sqrt(f32(squares / x.length)))) / 127) : 1;
  const planes = new Uint32Array(x.length / 4);
  for (let i = 0; i < x.length; i++) {
    const value = f32(rotated[i] / scale);
    const abs = Math.abs(value);
    const floor = Math.floor(abs);
    const q = Math.min(127, abs - floor === 0.5 ? floor + (floor & 1) : Math.round(abs));
    const base = (i >>> 5) * 8;
    const mask = 1 << (i & 31);
    if (value < 0) planes[base] |= mask;
    for (let bit = 0; bit < 7; bit++) {
      if (q & (1 << bit)) planes[base + bit + 1] |= mask;
    }
  }
  return {planes, scale};
}

// Eight independent output rows per group, sixteen lanes sharing each dot.
export const shader = `
@group(0) @binding(0) var<storage,read> activation: array<u32>;
@group(0) @binding(1) var<storage,read> pn: array<u32>;
@group(0) @binding(2) var<storage,read> levels: array<u32>;
@group(0) @binding(3) var<storage,read_write> sums: array<i32>;
var<workgroup> partial: array<i32,128>;

@compute @workgroup_size(16,8)
fn main(@builtin(local_invocation_id) lane: vec3u, @builtin(workgroup_id) group: vec3u) {
  let row = group.x * 8u + lane.y;
  let width = arrayLength(&activation) / 8u;
  let slot = lane.y * 16u + lane.x;
  var acc = 0i;
  if (row < arrayLength(&sums)) {
    for (var c = lane.x; c < width; c += 16u) {
      let i = 2u * (row * width + c);
      let sign = activation[8u*c];
      let p = (pn[i] & ~sign) | (pn[i+1u] & sign);
      let n = (pn[i+1u] & ~sign) | (pn[i] & sign);
      var dot = 0i;
      for (var b = 0u; b < 7u; b++) {
        let mask = activation[8u*c + b + 1u];
        dot += (i32(countOneBits(mask & p)) - i32(countOneBits(mask & n))) << b;
      }
      let idx = (row * width + c) / 4u;
      let level = (levels[idx / 4u] >> ((idx % 4u)*8u)) & 255u;
      acc += i32(level) * dot;
    }
  }
  partial[slot] = acc;
  workgroupBarrier();
  for (var step = 8u; step > 0u; step /= 2u) {
    if (lane.x < step) { partial[slot] += partial[slot + step]; }
    workgroupBarrier();
  }
  if (lane.x == 0u && row < arrayLength(&sums)) { sums[row] = partial[slot]; }
}`;

export class Projections {
  constructor(device, pipeline, config, profile = false) {
    this.device = device;
    this.pipeline = pipeline;
    this.weights = new Map();
    this.weightBytes = 0;
    this.profile = profile ? {} : null;
    if (profile && device.features.has('timestamp-query')) {
      this.queries = device.createQuerySet({type:'timestamp',count:2});
      this.queryResult = device.createBuffer({size:16,usage:GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC});
    }
    this.activation = device.createBuffer({size: config.n_ff, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST});
    const size = config.n_vocab * 4;
    this.sums = device.createBuffer({size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC});
    this.readback = device.createBuffer({size:size+16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
  }

  async load(name, file, masks, levels, scale) {
    const [rows, rowBytes] = masks.shape;
    const levelBytes = rowBytes / 32;
    // Round to 256 rows so storage binding offsets meet WebGPU alignment.
    const tile = Math.floor((32 * 1024 ** 2) / rowBytes / 256) * 256;
    const chunks = [];
    const upload = async (tensor, row, count, stride) => {
      const start = tensor.offset + row * stride;
      const data = await file.slice(start, start + count * stride).arrayBuffer();
      const buffer = this.device.createBuffer({size: data.byteLength, usage: GPUBufferUsage.STORAGE, mappedAtCreation: true});
      new Uint8Array(buffer.getMappedRange()).set(new Uint8Array(data));
      buffer.unmap();
      return buffer;
    };
    for (let row = 0; row < rows; row += tile) {
      const count = Math.min(rows - row, tile);
      const pn = await upload(masks, row, count, rowBytes);
      const lv = await upload(levels, row, count, levelBytes);
      const resources = [
        {buffer: this.activation, size: rowBytes * 4},
        {buffer: pn}, {buffer: lv}, {buffer: this.sums, offset: row * 4, size: count * 4},
      ];
      const bind = this.device.createBindGroup({layout: this.pipeline.getBindGroupLayout(0),
        entries: resources.map((resource, binding) => ({binding, resource}))});
      chunks.push({bind, count, row, pn, lv});
      this.weightBytes += pn.size+lv.size;
    }
    this.weights.set(name, {chunks, scale, width: rowBytes * 4});
  }

  // Exercise the real dot pipeline with resident weights at a single synchronization
  // boundary. This isolates dispatch and weight traffic from activation coding and readback.
  async kernelProbe(names, repetitions = 24) {
    const rows=[];
    for (const name of names) {
      const w=this.weights.get(name);
      const bytes=w.width*w.scale.length*(1/4+1/128);
      const issue=(n,timed)=>{
        const cmd=this.device.createCommandEncoder();
        const pass=cmd.beginComputePass(timed && this.queries ? {timestampWrites:{
          querySet:this.queries,beginningOfPassWriteIndex:0,endOfPassWriteIndex:1}} : {});
        pass.setPipeline(this.pipeline);
        for(let i=0;i<n;i++) for(const chunk of w.chunks) {
          pass.setBindGroup(0,chunk.bind);
          pass.dispatchWorkgroups(Math.ceil(chunk.count/8));
        }
        pass.end();
        if(timed && this.queries){
          cmd.resolveQuerySet(this.queries,0,2,this.queryResult,0);
          cmd.copyBufferToBuffer(this.queryResult,0,this.readback,0,16);
        }
        this.device.queue.submit([cmd.finish()]);
      };
      issue(2,false);
      await this.device.queue.onSubmittedWorkDone();
      const start=performance.now();
      issue(repetitions,true);
      await this.device.queue.onSubmittedWorkDone();
      const wallMs=(performance.now()-start)/repetitions;
      let gpuMs=null;
      if(this.queries){
        await this.readback.mapAsync(GPUMapMode.READ,0,16);
        const ts=new BigUint64Array(this.readback.getMappedRange(0,16));
        gpuMs=Number(ts[1]-ts[0])/1e6/repetitions;
        this.readback.unmap();
      }
      rows.push({name,repetitions,weightBytes:bytes,wallMs,gpuMs,
        effectiveWeightGBps:bytes/(gpuMs??wallMs)/1e6});
    }
    return rows;
  }

  async run(name, x, signs, rotationScale) {
    const weights = this.weights.get(name);
    if (!weights || x.length !== weights.width) throw Error('Invalid projection ' + name);
    const start = this.profile ? performance.now() : 0;
    const {planes, scale} = encodeActivation(x, signs, rotationScale);
    const encoded = this.profile ? performance.now() : 0;
    this.device.queue.writeBuffer(this.activation, 0, planes);
    const cmd = this.device.createCommandEncoder();
    const pass = cmd.beginComputePass(this.queries ? {timestampWrites:{querySet:this.queries,beginningOfPassWriteIndex:0,endOfPassWriteIndex:1}} : {});
    pass.setPipeline(this.pipeline);
    for (const {bind, count} of weights.chunks) {
      pass.setBindGroup(0, bind);
      pass.dispatchWorkgroups(Math.ceil(count / 8));
    }
    pass.end();
    const size = weights.scale.byteLength;
    cmd.copyBufferToBuffer(this.sums, 0, this.readback, 0, size);
    const timestampOffset = Math.ceil(size / 8) * 8;
    if (this.queries) {
      cmd.resolveQuerySet(this.queries,0,2,this.queryResult,0);
      cmd.copyBufferToBuffer(this.queryResult,0,this.readback,timestampOffset,16);
    }
    const readBytes = this.queries ? timestampOffset + 16 : size;
    this.device.queue.submit([cmd.finish()]);
    await this.readback.mapAsync(GPUMapMode.READ, 0, readBytes);
    try {
      const mapped = this.readback.getMappedRange(0, readBytes);
      const dots = new Int32Array(mapped,0,size/4);
      const ready = this.profile ? performance.now() : 0;
      const output = weights.scale.map((s, i) => bf16(f32(f32(dots[i]) * scale) * s));
      if (this.profile) {
        const stage=name.replace(/^blk\.\d+\./,'');
        const p=this.profile[stage]??={submissions:0,dispatches:0,readbacks:0,uploadBytes:0,
          downloadBytes:0,weightBytes:0,encodeCpuMs:0,submitAndWaitMs:0,scaleCpuMs:0,gpuMs:this.queries?0:null};
        p.submissions++; p.readbacks++; p.dispatches+=weights.chunks.length;
        p.uploadBytes+=planes.byteLength; p.downloadBytes+=size;
        p.weightBytes+=weights.width*weights.scale.length*(1/4+1/128);
        p.encodeCpuMs+=encoded-start; p.submitAndWaitMs+=ready-encoded;
        p.scaleCpuMs+=performance.now()-ready;
        if(this.queries) {
          const ts=new BigUint64Array(mapped,timestampOffset,2);
          p.gpuMs+=Number(ts[1]-ts[0])/1e6;
        }
      }
      return output;
    } finally { this.readback.unmap(); }
  }
}
