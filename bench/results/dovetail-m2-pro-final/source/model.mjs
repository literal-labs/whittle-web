import {Projections, shader} from './projection.mjs';
import {ternaryEmbeddingReader} from './embedding.mjs';
import {Tokenizer} from './tokenizer.mjs';

export async function readHeader(file) {
  const bytes = await file.slice(0, 16).arrayBuffer();
  if (bytes.byteLength !== 16 || new TextDecoder().decode(bytes.slice(0, 8)) !== 'WHITLBIN')
    throw Error('Choose a WHITLBIN checkpoint.');
  const size = Number(new DataView(bytes).getBigUint64(8, true));
  if (size < 2 || size > 8 * 1024 ** 2 || 16 + size > file.size) throw Error('Invalid model header length.');
  const header = JSON.parse(await file.slice(16, 16 + size).text());
  const c = header.config;
  const dims = {group_size:128, n_layer:32, n_embd:4096, n_ff:12288, n_head:16, n_head_kv:4,
    head_dim:256, rotary_dim:64, linear_num_key_heads:16, linear_num_value_heads:32,
    linear_key_head_dim:128, linear_value_head_dim:128, linear_conv_kernel_dim:4, n_vocab:248320};
  if (header.version !== 1 || c.quant !== 'ternary-grouped' || !c.attn_output_gate ||
      Object.entries(dims).some(([k,v]) => c[k] !== v) || c.layer_types?.length !== c.n_layer ||
      c.layer_types.some(kind => !['full_attention','linear_attention'].includes(kind)) ||
      !Array.isArray(c.eos_ids) || !(c.rms_norm_eps > 0 && c.rope_theta > 0))
    throw Error('This demo supports Dovetail Qwen3.5 9B ternary-grouped checkpoints.');
  const tensors = new Map();
  for (const t of header.tensors) {
    const bytesPerElement = {f32:4, bf16:2, u8:1}[t.dtype];
    if (!bytesPerElement || !Number.isSafeInteger(t.offset) || t.offset < size + 16 ||
        !Number.isSafeInteger(t.nbytes) || t.offset + t.nbytes > file.size ||
        !Array.isArray(t.shape) || t.shape.some(x => !Number.isSafeInteger(x) || x < 1) ||
        t.shape.reduce((n,x) => n*x, bytesPerElement) !== t.nbytes || tensors.has(t.name))
      throw Error('Invalid tensor entry ' + t.name);
    tensors.set(t.name, t);
  }
  const requireTensor = (name, dtype, ...shape) => {
    const t = tensors.get(name);
    if (!t || t.dtype !== dtype || t.shape.length !== shape.length ||
        shape.some((n,i) => n !== null && n !== t.shape[i])) throw Error('Unexpected or missing tensor ' + name);
    return t;
  };
  return {config:c, tensors, requireTensor};
}

export async function loadModel(file, progress, fail, profile = false, subgroups = false, draftHead = false) {
  const {config:c, tensors, requireTensor} = await readHeader(file);
  const dense = tensors.has('token_embd.weight') ? requireTensor('token_embd.weight', 'bf16', c.n_vocab, c.n_embd) : null;
  const read = async (name, Type) => {
    const t = tensors.get(name);
    if (!t) throw Error('Missing tensor ' + name);
    return new Type(await file.slice(t.offset, t.offset + t.nbytes).arrayBuffer());
  };
  const floats = new Map();
  const loadFloat = async (name, ...shape) => {
    requireTensor(name, 'f32', ...shape);
    const data = await read(name, Float32Array);
    floats.set(name, data);
    return data;
  };
  progress('Opening tokenizer');
  const tokenizer = new Tokenizer(await read('tokenizer.pieces', Uint8Array),
    await read('tokenizer.types', Uint8Array), await read('tokenizer.special', Uint8Array),
    await read('tokenizer.merges', Float32Array));
  if (!navigator.gpu) throw Error('WebGPU is unavailable. Open this demo in a WebGPU browser on localhost or HTTPS.');
  const adapter = await navigator.gpu.requestAdapter({powerPreference:'high-performance'});
  if (!adapter) throw Error('No WebGPU adapter is available. Check hardware acceleration in your browser.');
  const requiredFeatures=[];
  if(profile && adapter.features.has('timestamp-query'))requiredFeatures.push('timestamp-query');
  const subgroup32=adapter.features.has('subgroups') && adapter.info.subgroupMinSize===32 && adapter.info.subgroupMaxSize===32;
  if(subgroups===true && !subgroup32)throw Error('This experimental schedule requires 32-lane WebGPU subgroups.');
  if(subgroups===true || (subgroups==='auto' && subgroup32 && adapter.info.vendor==='apple' && c.rope_theta===10000000))
    requiredFeatures.push('subgroups');
  const device = await adapter.requestDevice({requiredFeatures});
  device.lost.then(info => { if (info.reason !== 'destroyed') fail('GPU device lost. ' + info.message); });
  device.addEventListener('uncapturederror', e => fail(e.error.message));
  try {
    const pipeline = await device.createComputePipelineAsync({layout:'auto',
      compute:{module:device.createShaderModule({code:shader}), entryPoint:'main'}});
    const projections = new Projections(device, pipeline, c, profile);
    const linear = async (name, width, rows) => {
      await projections.load(name, file, requireTensor(name+'.pn','u8',rows,width/4),
        requireTensor(name+'.levels','u8',rows,width/128), await loadFloat(name+'.wscale',rows));
    };
    const signs = await loadFloat('rot.signs',512);
    const [rotation] = await loadFloat('rot.scale',1);
    await loadFloat('output_norm.weight', c.n_embd);
    const planeRows = await loadFloat('output_plane.rows', null);
    if (planeRows.some(i => !Number.isInteger(i) || i < 0 || i >= c.n_vocab)) throw Error('Invalid output plane index.');
    progress('Loading vocabulary projection');
    await linear('output', c.n_embd, c.n_vocab);
    await linear('output_plane', c.n_embd, planeRows.length);
    let draftEmbeddings;
    const hasDraft=draftHead==='auto'?requiredFeatures.includes('subgroups') && tensors.has('mtp.fc.pn'):!!draftHead;
    if(hasDraft){
      progress('Loading multi-token prediction head');
      for(const name of ['pre_fc_norm_embedding','pre_fc_norm_hidden','norm','blk.0.attn_norm','blk.0.ffn_norm'])
        await loadFloat('mtp.'+name+'.weight',c.n_embd);
      for(const name of ['attn_q_norm','attn_k_norm'])await loadFloat('mtp.blk.0.'+name+'.weight',c.head_dim);
      await linear('mtp.fc',8192,4096);
      for(const [name,input,output] of [['attn_q',4096,8192],['attn_k',4096,1024],['attn_v',4096,1024],
        ['attn_output',4096,4096],['ffn_gate',4096,12288],['ffn_up',4096,12288],['ffn_down',12288,4096]])
        await linear('mtp.blk.0.'+name,input,output);
      // Gather the target vocabulary rows used by the native draft head once at load.
      // Packing these rows avoids streaming the entire vocabulary for each proposal.
      const byId=Array.from(planeRows,(id,i)=>[id,i]).sort((a,b)=>a[0]-b[0]);
      const gather=async(tensor,stride,store)=>{
        const tileRows=Math.max(1,Math.floor(8*1024*1024/stride));
        for(let p=0;p<byId.length;){
          const start=Math.floor(byId[p][0]/tileRows)*tileRows,end=Math.min(start+tileRows,c.n_vocab);
          const bytes=new Uint8Array(await file.slice(tensor.offset+start*stride,tensor.offset+end*stride).arrayBuffer());
          while(p<byId.length && byId[p][0]<end){
            const [id,index]=byId[p++],offset=(id-start)*stride;
            store(index,bytes.subarray(offset,offset+stride));
          }
        }
      };
      const tensorsForDraft=[],parts=[];
      for(const [suffix,stride] of [['pn',1024],['levels',32]]){
        const tensor=tensors.get('output.'+suffix), data=new Uint8Array(planeRows.length*stride);
        await gather(tensor,stride,(index,bytes)=>data.set(bytes,index*stride));
        tensorsForDraft.push({shape:[planeRows.length,stride],offset:parts.reduce((n,p)=>n+p.byteLength,0)});
        parts.push(data);
      }
      await projections.load('mtp.output',new Blob(parts),...tensorsForDraft,
        Float32Array.from(planeRows,id=>floats.get('output.wscale')[id]));
      if(draftHead==='resident-mtp-gpu' && dense && planeRows.length===32768){
        // A draft can only select one of these rows. Four 64 MiB banks fit the
        // default storage binding limits and keep chained proposals on the GPU.
        const rowBytes=c.n_embd*2,bankRows=8192;
        draftEmbeddings=Array.from({length:4},()=>device.createBuffer({
          label:'Draft BF16 embedding bank',size:bankRows*rowBytes,usage:GPUBufferUsage.STORAGE,mappedAtCreation:true}));
        const banks=draftEmbeddings.map(b=>new Uint8Array(b.getMappedRange()));
        await gather(dense,rowBytes,(index,bytes)=>banks[Math.floor(index/bankRows)].set(bytes,(index%bankRows)*rowBytes));
        for(const b of draftEmbeddings)b.unmap();
      }
    }
    for (let i = 0; i < c.n_layer; i++) {
      progress('Loading layer ' + (i+1) + ' of ' + c.n_layer);
      const prefix = 'blk.' + i + '.';
      const fp = (name,...shape) => loadFloat(prefix+name,...shape);
      const tg = (name,width,rows) => linear(prefix+name,width,rows);
      await fp('attn_norm.weight',4096);
      await fp('ffn_norm.weight',4096);
      if (c.layer_types[i] === 'full_attention') {
        await tg('attn_q',4096,8192);
        await tg('attn_k',4096,1024);
        await tg('attn_v',4096,1024);
        await tg('attn_output',4096,4096);
        await fp('attn_q_norm.weight',256);
        await fp('attn_k_norm.weight',256);
      } else {
        await tg('la_in_qkv',4096,8192);
        await tg('la_in_z',4096,4096);
        await tg('la_out',4096,4096);
        await fp('la_in_a.weight',32,4096);
        await fp('la_in_b.weight',32,4096);
        await fp('la_conv.weight',8192,4);
        await fp('la_A_log',32);
        await fp('la_dt_bias',32);
        await fp('la_norm.weight',128);
      }
      await tg('ffn_gate',4096,12288);
      await tg('ffn_up',4096,12288);
      await tg('ffn_down',12288,4096);
    }
    const packedEmbedding = dense ? null : ternaryEmbeddingReader(file,
      requireTensor('token_embd.pn','u8',c.n_vocab,c.n_embd/4),
      requireTensor('token_embd.gscale','f32',c.n_vocab,c.n_embd/128),c.n_embd,signs);
    const memory={gpuWeightBytes:projections.weightBytes+(draftEmbeddings?.reduce((total,b)=>total+b.size,0)??0),
      gpuScratchBytes:projections.activation.size+projections.sums.size+projections.readback.size+(projections.queryResult?.size??0),
      workerFloatWeightBytes:[...floats.values()].reduce((n,a)=>n+a.byteLength,0)};
    const readEmbedding=async id=>{
      if(packedEmbedding)return packedEmbedding(id);
      const offset=dense.offset+id*c.n_embd*2;
      const row=new Uint16Array(await file.slice(offset,offset+c.n_embd*2).arrayBuffer());
      return new Float32Array(Uint32Array.from(row,value=>value<<16).buffer);
    };
    const embeddingCache=requiredFeatures.includes('subgroups')?new Map():null;
    return {config:c,floats,tokenizer,device,memory,projections,draftEmbeddings,hasDraft,embeddingCache,
      embeddingFormat:dense?'dense-bf16':'ternary-grouped',
      adapterFeatures:[...adapter.features].sort(),
      project:(prefix,x) => projections.run(prefix,x,signs,rotation),
      embedding(id) {
        if(!Number.isInteger(id)||id<0||id>=c.n_vocab)throw Error('Invalid token ID');
        if(!embeddingCache)return readEmbedding(id);
        const hit=embeddingCache.get(id);
        if(hit){embeddingCache.delete(id);embeddingCache.set(id,hit);return hit;}
        const pending=readEmbedding(id).catch(error=>{
          if(embeddingCache.get(id)===pending)embeddingCache.delete(id);
          throw error;
        });
        if(embeddingCache.size===1024)embeddingCache.delete(embeddingCache.keys().next().value);
        embeddingCache.set(id,pending);return pending;
      }};
  } catch (error) { device.destroy(); throw error; }
}
