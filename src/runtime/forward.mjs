import {WasmRecurrence} from '../../kernels/recurrence.mjs';
import {bf16,encodeActivation} from './projection.mjs';

// Single-token text decoder for Whittle's Qwen3.5 trunk. Projections run on
// WebGPU. The worker owns FP32 activations, the DeltaNet state and FP16 KV.
const f32 = Math.fround;
const expf = x => f32(Math.exp(x));
const sigmoid = x => f32(1 / f32(1 + expf(-x)));
const silu = x => f32(x / f32(1 + expf(-x)));
const rsqrt = x => f32(1 / f32(Math.sqrt(x)));

function dot(x, y, offset = 0) {
  let sum = 0;
  for (let i = 0; i < x.length; i++) sum = f32(sum + x[i] * y[offset + i]);
  return sum;
}

function roundedDot(x,y,offset=0) {
  let sum=0;
  for (let i=0;i<x.length;i++) sum=f32(sum+f32(x[i]*y[offset+i]));
  return sum;
}

const referenceMath={exp:expf,log1p:Math.log1p,bfSilu:silu,bfSigmoid:sigmoid,silu,sigmoid,dot};

function norm(input, weight, eps, out = new Float32Array(input.length), math=referenceMath) {
  const scale = rsqrt(f32(f32(math.dot(input, input) / input.length) + eps));
  for (let i = 0; i < input.length; i++) out[i] = f32(input[i] * scale) * weight[i];
  return out;
}

function addResidual(x, delta) {
  for (let i = 0; i < x.length; i++) x[i] += delta[i];
}

// Qwen text positions rotate the first rotary_dim channels of each head.
function rotate(head, pos, frequencies, math) {
  const row=math.trig?.(pos);
  for (let i = 0; i < frequencies.length; i++) {
    const a = f32(pos * frequencies[i]);
    const c = row?row[i]:f32(Math.cos(a));
    const s = row?row[i+frequencies.length]:f32(Math.sin(a));
    const j = i + frequencies.length;
    const x = head[i], y = head[j];
    head[i] = x * c - f32(y * s);
    head[j] = y * c + f32(x * s);
  }
}

export function deltaStep(state, q, k, v, decay, beta, out) {
  // S is [key, value]. Iterate over contiguous rows, preserving each
  // column's sequential reduction over the keys.
  const dv = v.length;
  const delta = new Float32Array(dv);
  for (let i = 0; i < k.length; i++) {
    const start = i * dv;
    for (let j = 0; j < dv; j++) {
      state[start + j] *= decay;
      delta[j] += k[i] * state[start + j];
    }
  }
  for (let j = 0; j < dv; j++) delta[j] = f32(v[j] - delta[j]) * beta;
  for (let i = 0; i < k.length; i++) {
    const start = i * dv;
    for (let j = 0; j < dv; j++) {
      state[start + j] += k[i] * delta[j];
      out[j] += q[i] * state[start + j];
    }
  }
}

class DeltaNet {
  constructor(c, wasm, slot, math) {
    this.math=math;
    this.wasm = wasm;
    this.slot = slot;
    const {linear_num_key_heads: nk, linear_num_value_heads: nv,
      linear_key_head_dim: dk, linear_value_head_dim: dv, linear_conv_kernel_dim: w} = c;
    this.state = wasm ? null : new Float32Array(nv * dk * dv);
    this.history = new Float32Array((w - 1) * (2 * nk * dk + nv * dv));
  }

  async step(h, c, weight, project, pos, trace) {
    const {linear_num_key_heads: nk, linear_num_value_heads: nv,
      linear_key_head_dim: dk, linear_value_head_dim: dv, linear_conv_kernel_dim: w} = c;
    const mixed = await project('la_in_qkv', h);
    const z = await project('la_in_z', h);
    if(trace){trace('mix',mixed);trace('z',z);}
    const conv = new Float32Array(mixed.length);
    const taps = weight('la_conv.weight');
    for (let ch = 0; ch < mixed.length; ch++) {
      let sum = 0;
      for (let t = 0; t < w - 1; t++)
        sum = f32(sum + this.history[t * mixed.length + ch] * taps[ch * w + t]);
      conv[ch] = this.math.silu(f32(sum + mixed[ch] * taps[ch * w + w - 1]));
    }
    trace?.('conv',conv);
    if (w > 1) {
      this.history.copyWithin(0, mixed.length);
      this.history.set(mixed, this.history.length - mixed.length);
    }

    const a = weight('la_in_a.weight'), b = weight('la_in_b.weight');
    const aLog = weight('la_A_log'), bias = weight('la_dt_bias');
    const gain = weight('la_norm.weight');
    const out = new Float32Array(nv * dv);
    const keyLen = nk * dk;
    const gates=trace?new Float32Array(nv*2):null;
    // q and k have nk heads; repeat them only when accessing the nv states.
    for (let kh = 0; kh < nk; kh++) {
      const q = conv.subarray(kh * dk, (kh + 1) * dk);
      const k = conv.subarray(keyLen + kh * dk, keyLen + (kh + 1) * dk);
      const qInv = rsqrt(f32(dot(q, q) + 1e-6));
      const kInv = rsqrt(f32(dot(k, k) + 1e-6));
      const qScale = rsqrt(dk);
      for (let i = 0; i < dk; i++) {
        q[i] = f32(q[i] * qInv) * qScale;
        k[i] *= kInv;
      }
      for (let head = kh * (nv / nk); head < (kh + 1) * (nv / nk); head++) {
        const gate = f32(this.math.dot(h, a, head * h.length) + bias[head]);
        const softplus = f32(Math.max(gate, 0) + f32(this.math.log1p(this.math.exp(-Math.abs(gate)))));
        const decay = this.math.exp(f32(-this.math.exp(aLog[head]) * softplus));
        const beta = f32(this.math.sigmoid(this.math.dot(h, b, head * h.length)));
        if(gates){gates[head]=decay;gates[nv+head]=beta;}
        const start = head * dv;
        const v = conv.subarray(2 * keyLen + start, 2 * keyLen + start + dv);
        const result = out.subarray(start, start + dv);
        if (this.wasm) this.wasm.step(this.slot,head,q,k,v,decay,beta,result);
        else {
          const state = this.state.subarray(head * dk * dv, (head + 1) * dk * dv);
          deltaStep(state, q, k, v, decay, beta, result);
        }
        norm(result, gain, c.rms_norm_eps, result,this.math);
        for (let i = 0; i < dv; i++) result[i] *= this.math.bfSilu(z[start + i]);
      }
    }
    if(trace){trace('gates',gates);trace('qk',conv);trace('ctx',out);if(this.state)trace('state',this.state);}
    return project('la_out', out);
  }
}

class Attention {
  constructor(c, math) {
    this.math=math;
    this.keys = [];
    this.values = [];
    this.freq = math.frequencies??Float32Array.from({length: c.rotary_dim / 2},
      (_, i) => c.rope_theta ** (-2 * i / c.rotary_dim));
  }

  async step(h, c, weight, project, pos) {
    const hd = c.head_dim, nkv = c.n_head_kv;
    const qg = await project('attn_q', h);
    const k = await project('attn_k', h);
    const v = await project('attn_v', h);
    const stride = c.attn_output_gate ? hd * 2 : hd;
    for (let head = 0; head < nkv; head++) {
      const key = k.subarray(head * hd, (head + 1) * hd);
      norm(key, weight('attn_k_norm.weight'), c.rms_norm_eps, key,this.math);
      rotate(key, pos, this.freq,this.math);
    }
    this.keys.push(new Float16Array(k));
    this.values.push(new Float16Array(v));

    const ctx = new Float32Array(c.n_head * hd);
    const scores = new Float32Array(pos + 1);
    for (let head = 0; head < c.n_head; head++) {
      const q = qg.subarray(head * stride, head * stride + hd);
      norm(q, weight('attn_q_norm.weight'), c.rms_norm_eps, q,this.math);
      rotate(q, pos, this.freq,this.math);
      const kv = Math.floor(head / (c.n_head / nkv)) * hd;
      let max = -Infinity;
      for (let t = 0; t <= pos; t++) {
        scores[t] = this.math.dot(q, this.keys[t], kv) / Math.sqrt(hd);
        max = Math.max(max, scores[t]);
      }
      let sum = 0;
      for (let t = 0; t <= pos; t++) {
        scores[t] = this.math.exp(scores[t] - max);
        sum = f32(sum + scores[t]);
      }
      const row = ctx.subarray(head * hd, (head + 1) * hd);
      for (let t = 0; t <= pos; t++) {
        const p = f32(scores[t] / sum);
        const val = this.values[t];
        for (let i = 0; i < hd; i++) row[i] += val[kv + i] * p;
      }
      if (c.attn_output_gate) {
        const offset = head * stride + hd;
        for (let i = 0; i < hd; i++) row[i] *= this.math.bfSigmoid(qg[offset + i]);
      }
    }
    return project('attn_output', ctx);
  }
}

export class Session {
  constructor(model) {
    if (typeof Float16Array !== 'function') throw new Error('This decoder needs a browser with Float16Array support.');
    this.model = model;
    this.math=model.nativeMath?{...model.nativeMath,dot:roundedDot}:referenceMath;
    this.pos = 0;
    this.valid = true;
    const linearLayers = model.config.layer_types.filter(k=>k==='linear_attention').length;
    this.wasm = model.wasmModule ? new WasmRecurrence(model.wasmModule,linearLayers) : null;
    let slot=0;
    this.layers = model.config.layer_types.map(kind => {
      if (kind === 'linear_attention') return new DeltaNet(model.config,this.wasm,slot++,this.math);
      if (kind === 'full_attention') return new Attention(model.config,this.math);
      throw new Error('Unknown Whittle layer type ' + kind);
    });
  }

  async eval(id, wantLogits = true) {
    const m = this.model, c = m.config;
    if (!this.valid) throw new Error('Start a new session to continue.');
    if (this.pos >= c.max_seq_len) throw new Error('Model context is full.');
    if (!Number.isInteger(id) || id < 0 || id >= c.n_vocab) throw new Error('Invalid token ID.');
    // Partial evaluation changes the recurrent state. A failed or concurrent
    // call cannot reuse it until the whole token has completed successfully.
    this.valid = false;
    const x = await m.embedding(id);
    for (let i = 0; i < this.layers.length; i++) {
      const prefix = 'blk.' + i + '.';
      const weight = name => m.floats.get(prefix + name);
      const project = (name, row) => m.project(prefix + name, row);
      const h = norm(x, weight('attn_norm.weight'), c.rms_norm_eps,undefined,this.math);
      const trace=this.trace ? (name,row)=>{if(this.trace.has(prefix+name))this.trace.set(prefix+name,row.slice());} : null;
      if(trace){
        trace('norm',h);
        trace('unit',new Float32Array([encodeActivation(h,m.floats.get('rot.signs'),m.floats.get('rot.scale')[0]).scale]));
      }
      const attention = await this.layers[i].step(h, c, weight, project, this.pos,trace);
      trace?.('attention',attention);
      addResidual(x, attention);
      norm(x, weight('ffn_norm.weight'), c.rms_norm_eps, h,this.math);
      trace?.('ffnorm',h);
      if (m.kernels) addResidual(x,await m.kernels.ffn(prefix,h));
      else {
        const gate = await project('ffn_gate', h);
        const up = await project('ffn_up', h);
        for (let j = 0; j < gate.length; j++) gate[j] = this.math.bfSilu(gate[j]) * up[j];
        addResidual(x, await project('ffn_down', gate));
      }
      trace?.('x',x);
    }
    let logits = null;
    if (wantLogits) {
      const h = norm(x, m.floats.get('output_norm.weight'), c.rms_norm_eps,undefined,this.math);
      logits = await m.project('output', h);
      const plane = await m.project('output_plane', h);
      const rows = m.floats.get('output_plane.rows');
      for (let i = 0; i < rows.length; i++) logits[rows[i]] = bf16(logits[rows[i]] + plane[i]);
    }
    this.pos++;
    this.valid = true;
    return logits;
  }
}

// Project independent prompt rows together. Recurrent and attention updates still
// consume each row in order, preserving the reference FP32 and KV semantics.
export class BatchedSession extends Session {
  async eval(id,wantLogits=true){return this.evalBlock([id],wantLogits);}
  async evalBlock(ids,wantLogits=true){
    const m=this.model,c=m.config;
    if(!this.valid || this.pos+ids.length>c.max_seq_len)throw Error('Invalid session or context full.');
    this.valid=false;
    const x=await Promise.all(ids.map(id=>m.embedding(id)));
    for(const [index,layer] of this.layers.entries()){
      const prefix='blk.'+index+'.';
      const weight=n=>m.floats.get(prefix+n);
      const project=(names,rows)=>m.batched.run(names.map(n=>prefix+n),rows);
      const h=x.map(row=>norm(row,weight('attn_norm.weight'),c.rms_norm_eps,undefined,this.math));
      const linear=c.layer_types[index]==='linear_attention';
      const names=linear?['la_in_qkv','la_in_z']:['attn_q','attn_k','attn_v'];
      const projections=await project(names,h);
      const outputName=linear?'la_out':'attn_output', middle=[];
      for(let i=0;i<ids.length;i++){
        const supplied=(name,row)=>name===outputName ? row : projections[names.indexOf(name)][i];
        middle.push(await layer.step(h[i],c,weight,supplied,this.pos+i));
      }
      const [attention]=await project([outputName],middle);
      for(let i=0;i<ids.length;i++){
        addResidual(x[i],attention[i]);
        norm(x[i],weight('ffn_norm.weight'),c.rms_norm_eps,h[i],this.math);
      }
      const [gate,up]=await project(['ffn_gate','ffn_up'],h);
      for(let i=0;i<ids.length;i++)for(let j=0;j<gate[i].length;j++)gate[i][j]=this.math.bfSilu(gate[i][j])*up[i][j];
      const [down]=await project(['ffn_down'],gate);
      for(let i=0;i<ids.length;i++)addResidual(x[i],down[i]);
    }
    this.pos+=ids.length;this.valid=true;
    if(!wantLogits)return null;
    const h=norm(x.at(-1),m.floats.get('output_norm.weight'),c.rms_norm_eps,undefined,this.math);
    const [[scores],[delta]]=await m.batched.run(['output','output_plane'],[h]);
    const rows=m.floats.get('output_plane.rows');
    for(let i=0;i<rows.length;i++)scores[rows[i]]=bf16(scores[rows[i]]+delta[i]);
    return scores;
  }
}
