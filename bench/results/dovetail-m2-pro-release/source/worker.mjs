import {ownedMemory} from './bench/memory.mjs';
import {PromptBatch} from './kernels/prefill.mjs';
import {loadModel} from './model.mjs';
import {ResidentSession,prepareResident} from './kernels/resident.mjs';
import {DeviceKernels} from './kernels/webgpu.mjs';
import {BatchedProjections} from './kernels/batch.mjs';
import {Session,BatchedSession} from './forward.mjs';
import {chatPrompt} from './tokenizer.mjs';
import {generateTokens, greedy} from './inference.mjs';
import {runWorkload} from './bench/workloads.mjs';

let model, session, previousTurn, evaluated = [], stopped = false, shownAtStop, busy = false, engine;
const context = 8192;
const send = (type, payload = {}) => postMessage({type, ...payload});
function newSession(capacity=context) { if(model.resident)return new ResidentSession(model,capacity);
  return model.batched ? new BatchedSession(model) : new Session(model); }
function dropSession() { session?.dispose?.(); session = null; evaluated = []; }
function reset() { dropSession();previousTurn=null; }
function check() { if (stopped) throw new DOMException('Stopped', 'AbortError'); }

async function generate(messages) {
  // The evaluated stream includes the assistant's no-thinking prefix and its
  // original BPE boundaries. Append to that exact history when the UI agrees.
  const follows=previousTurn && messages.length===previousTurn.messages.length+1 &&
    previousTurn.messages.every((m,i)=>m.role===messages[i].role && m.content===messages[i].content);
  const ids=follows?previousTurn.tokens.concat(model.tokenizer.encode('<|im_end|>\n'+chatPrompt([messages.at(-1)]))):
    model.tokenizer.encode(chatPrompt(messages));
  if (ids.length >= context) throw Error('This conversation fills the 8,192-token context. Start a new chat or shorten the message.');
  if (!session || evaluated.length >= ids.length || evaluated.some((id,i)=>id!==ids[i])) {
    dropSession();
    session = newSession();
  }
  const decoder = new TextDecoder();
  const limit = Math.min(256, context - ids.length);
  let count=0,text='';
  const delivered=[];
  function piece(value){text+=value;send('piece',{text:value,count});}
  function remember(shown){
    previousTurn={messages:[...messages,{role:'assistant',content:shown?.text??text}],
      tokens:ids.concat(shown?delivered.slice(0,shown.count):delivered)};
  }
  let result;
  try{
    result=await generateTokens(session, ids, evaluated.length, limit, {
    check,
    before(i,total) { check(); send('status',{text:'Reading prompt · '+(i+1)+' / '+total}); },
    evaluated(id) { evaluated.push(id); },
    token(id,n,eos) {
      if (!eos) {
        count = n;
        delivered.push(id);piece(decoder.decode(model.tokenizer.bytes(id),{stream:true}));
      }
    },
  });
  }catch(e){
    if(e.name!=='AbortError')throw e;
    const tail=decoder.decode();if(tail)piece(tail);
    if(shownAtStop?.text??text)remember(shownAtStop);else dropSession();
    send('done',{reason:'Stopped',text:'Stopped'});return;
  }
  const tail=decoder.decode();if(tail)piece(tail);
  remember();
  send('done',{reason:result.reason==='eos' ? 'Complete' : (limit===256 ? 'Reply limit reached' : 'Context full'),
    count, seconds:result.decodeMs/1000});
}

async function benchmark(job) {
  const decoder = new TextDecoder();
  const isolated = newSession(job.context);
  try {
  let lastProgress = -Infinity;
  if (model.projections.profile) model.projections.profile = {};
  const result = await runWorkload(isolated, job, {
    check, evaluated() {},
    before(i,total,phase='prefill') {
      check();
      if (performance.now() - lastProgress > 200 || i+1===total) {
        send('benchProgress',{phase,index:i+1,total});
        lastProgress = performance.now();
      }
    },
    token(id,count,eos) {
      send('benchPiece',{count,text:eos ? decoder.decode() : decoder.decode(model.tokenizer.bytes(id),{stream:true})});
    },
  });
  if (model.projections.profile) {
    result.profile=model.projections.profile;
    if(job.name==='profile-decode') result.kernelProbe=await model.projections.kernelProbe(
      ['blk.0.ffn_gate','blk.0.ffn_down','blk.0.la_in_qkv','output']);
  }
  result.memory=ownedMemory(model,isolated);
  send('benchResult',{result});
  } finally {isolated.dispose?.();}
}

onmessage = async ({data}) => {
  if (data.type === 'stop') { stopped = true;shownAtStop=data.shown;return; }
  if (busy) return;
  busy = true;
  stopped = false;shownAtStop=undefined;
  try {
    if (data.type === 'load') {
      engine = data.engine || 'auto';
      const tileEngines=['resident-tiled','resident-lookahead','resident-mtp','resident-mtp-gpu','resident-mtp-signed',
        'resident-mtp-flex','resident-mtp-confidence','resident-mtp-kv','resident-mtp-rms','resident-mtp-rms-kv','resident-mtp-rms-kv-confidence'];
      const subgroupEngines=['resident-subgroup',...tileEngines];
      const engines=['auto','reference','wasm','gpu-ffn','resident','resident-scan','resident-batch',
        'batch','batch-simd','batch-native','resident-native','resident-fused','kernel-sweep',...subgroupEngines];
      if(!engines.includes(engine))throw Error('Unknown engine '+engine);
      const start = performance.now();
      if (typeof Float16Array !== 'function') throw Error('This browser needs Float16Array support.');
      const automatic=engine==='auto';
      const subgroups=automatic?'auto':subgroupEngines.includes(engine)||engine==='kernel-sweep';
      const draft=automatic?'auto':engine.startsWith('resident-mtp')?engine:false;
      model=await loadModel(data.file,text=>send('status',{text}),text=>send('fatal',{text}),data.profile,subgroups,draft);
      if(automatic){
        engine=model.device.features.has('subgroups')?'resident-lookahead':'reference';
        if(model.hasDraft)engine='resident-mtp-rms-kv-confidence';
      }
      model.draftConfidence=engine.endsWith('-confidence');
      model.tiledKeys=engine==='resident-mtp-kv' || engine.startsWith('resident-mtp-rms-kv');
      model.subgroupRms=engine.startsWith('resident-mtp-rms');
      model.variablePrompt=engine==='resident-mtp-flex' || model.draftConfidence || model.tiledKeys || model.subgroupRms;
      model.signedBatch=engine==='resident-mtp-signed' || model.variablePrompt;
      model.mtp=engine.startsWith('resident-mtp');
      model.lookahead=engine==='resident-lookahead'||model.mtp;
      model.tiled=tileEngines.includes(engine);
      model.subgroup=subgroupEngines.includes(engine);
      model.fused=engine==='resident-fused'||model.subgroup;
      if(engine.endsWith('-native') || model.fused){
        const {loadNativeMath}=await import('./kernels/native-math.mjs');
        model.nativeMath=await loadNativeMath();model.config.rms_norm_eps=Math.fround(model.config.rms_norm_eps);
      }
      if (['wasm','gpu-ffn','batch','batch-simd','batch-native'].includes(engine)) model.wasmModule=await WebAssembly.compileStreaming(fetch('./kernels/recurrence.wasm'));
      const resident=engine.startsWith('resident');
      model.fastSum=resident && engine!=='resident';
      if(resident || engine==='gpu-ffn')model.kernels=await DeviceKernels.create(model);
      if(resident)model.resident=await prepareResident(model);
      if(model.fused || engine==='resident-batch' || engine==='resident-native')model.promptBatch=await PromptBatch.create(model);
      if(model.tiled){
        // Short turns and final partial blocks can use the narrower pipelines.
        model.promptSizes=[await PromptBatch.create(model,64),model.promptBatch,await PromptBatch.create(model,4),await PromptBatch.create(model,2)];
        if(model.draftConfidence)model.promptSizes.splice(3,0,await PromptBatch.create(model,3));
        model.promptBatch=model.promptSizes[0];
      }
      model.useCodec=['batch-simd','batch-native'].includes(engine);
      if(engine==='batch' || model.useCodec) model.batched=await BatchedProjections.create(model);
      const loadMs = performance.now()-start;
      let check;
      if (data.verify) {
        const references = {'dovetail-2':[513,279,1379,4047], 'dovetail-4':[513,279,4252,10926],
          'whittle-9b':[513,279,1132,5981]};
        const expected = references[data.verify];
        if (!Array.isArray(expected)) throw Error('Unknown verification checkpoint.');
        const probe = newSession(16);
        let input = 1;
        const actual = [];
        for (let i=0;i<expected.length;i++) {
          send('status',{text:'Checking GPU output · '+(i+1)+' / '+expected.length});
          input = greedy(await probe.eval(input)); actual.push(input);
        }
        probe.dispose?.();
        if (actual.some((id,i)=>id!==expected[i])) throw Error('GPU parity mismatch: '+actual.join(', '));
        check = 'GPU check passed · '+actual.join(', ');
      }
      const {vendor,architecture,description,isFallbackAdapter,subgroupMinSize,subgroupMaxSize} = model.device.adapterInfo;
      reset();
      send('ready',{check,engine,embeddingFormat:model.embeddingFormat,drafting:model.mtp?'checkpoint MTP with suffix proposals':model.lookahead?'suffix proposals':'disabled',
        memory:ownedMemory(model,null),profile:!!data.profile,loadMs,firstUseMs:performance.now()-start-loadMs,
        adapter:{vendor,architecture,description,isFallbackAdapter,subgroupMinSize,subgroupMaxSize,
          features:model.adapterFeatures,enabledFeatures:[...model.device.features].sort(),
          wgslFeatures:[...(navigator.gpu.wgslLanguageFeatures??[])].sort()}});
    } else if (data.type==='diagnose') {
      if(data.sweep){const {sweep}=await import('./bench/kernel-sweep.mjs');send('diagnostic',{rows:await sweep(model)});return;}
      if(data.trace?.inspect){const {diagnose}=await import('./bench/diagnose.mjs');send('diagnostic',{rows:await diagnose(model,data.trace)});return;}
      if(data.trace){
        const {compareNativeTrace}=await import('./bench/native-trace.mjs');
        send('diagnostic',{rows:await compareNativeTrace(model,data.trace)});return;
      }
      const {diagnose}=await import('./bench/diagnose.mjs');
      const {checkMath}=await import('./bench/math-check.mjs');
      send('diagnostic',{rows:await diagnose(model),math:await checkMath(model.device)});
    } else if (data.type==='generate') await generate(data.messages);
    else if (data.type==='benchmark') await benchmark(data.job);
    else if (data.type==='reset') reset();
  } catch (error) {
    if (data.type==='generate') reset();
    if (data.type==='benchmark') send('benchError',{text:error.message,cancelled:error.name==='AbortError'});
    else if (data.type==='generate' && error.name==='AbortError') send('done',{reason:'Stopped',text:'Stopped'});
    else send(data.type==='load'?'fatal':'error',{text:error.message});
  } finally { busy = false; }
};
