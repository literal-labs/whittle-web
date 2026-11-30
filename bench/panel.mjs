import {counting,probe,nativeRandomIds} from './workloads.mjs';
import {csvReport,summarize,interTokenGaps} from './report.mjs';

const el=id=>document.getElementById(id);
const workloadLabels={gen_mtp0_code_greedy:'ISO-8601',gen_mtp0_arith_greedy:'Train arithmetic',
  gen_mtp0_prose_greedy:'Coastal towns',gen_mtp0_copy_greedy:'Python rewrite'};
const text=(id,s)=>{el(id).textContent=s;};
const loadJSON=async path=>{
  const response=await fetch(path,{cache:'no-store'});
  if(!response.ok) throw Error('Could not load '+path);
  return response.json();
};
// Files fingerprinted in benchmark reports, in addition to the selected fixtures.
const sources=[
  'index.html','style.css','assets/jan.woff2',
  'assets/literal-labs.svg','assets/whittle-mark.png','chat.mjs',
  'src/runtime/device.mjs','src/ui/local-setup.mjs','src/documents/documents.mjs',
  'assets/pdf.min.mjs','assets/pdf.worker.min.mjs','assets/fflate.mjs',
  'src/runtime/checkpoint.mjs','src/chat/chat-tools.mjs','src/chat/chat-settings.mjs',
  'src/chat/settings-panel.mjs','src/ui/pixel-art.mjs','src/ui/release-view.mjs',
  'worker.mjs','src/runtime/inference.mjs','src/runtime/embedding.mjs',
  'src/runtime/model.mjs','kernels/mtp.mjs','kernels/lookahead.mjs',
  'kernels/ballot-pack.mjs','kernels/bulk-delta.mjs','kernels/quant-dot.mjs',
  'kernels/native-math.mjs','kernels/native-math.bin.gz','kernels/prefill.mjs',
  'kernels/ordered-sum.mjs','kernels/precision.mjs','kernels/batch.mjs',
  'kernels/decoder-shaders.mjs','kernels/resident.mjs','kernels/webgpu.mjs',
  'kernels/recurrence.wasm','kernels/recurrence.mjs','src/runtime/projection.mjs',
  'src/runtime/forward.mjs','src/runtime/tokenizer.mjs','bench/workloads.mjs',
  'bench/panel.mjs','bench/memory.mjs','bench/report.mjs',
  'bench/fixtures/ios.json','bench/hash.mjs','bench/hash-worker.mjs',
];
async function digestText(value) {
  const buffer=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return Array.from(new Uint8Array(buffer),n=>n.toString(16).padStart(2,'0')).join('');
}
export async function sourceHashes(workloads,compact=false) {
  const fixtures=workloads.filter(j=>j.kind==='regression' || (j.source && j.kind!=='synthetic')).map(j=>'bench/fixtures/'+j.name+'.json');
  if(workloads.some(j=>j.kind==='synthetic'))fixtures.push('bench/fixtures/whittle-9b-synthetic.json');
  if(compact)fixtures.push('bench/fixtures/compact-cpu.json');
  return Object.fromEntries(await Promise.all(sources.concat(fixtures).map(async path=>{
    const res=await fetch(path,{cache:'no-store'});
    if(!res.ok) throw Error('Missing source '+path);
    const hash=await crypto.subtle.digest('SHA-256',await res.arrayBuffer());
    return [path,Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')];
  })));
}
function download(value,type,name){
  const url=URL.createObjectURL(new Blob([value],{type}));
  const a=document.createElement('a'); a.href=url; a.download=name; a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export function installBenchmark({getWorker,lock}) {
  let meta, file, digest, hashWorker, rejectHash, active=false, cancelled=false, current, report, abort;
  function recordTextPaint(entries){
    if(!current || current.paintMs!==null)return;
    const entry=entries.find(e=>e.element===current.output.parentElement && e.identifier==='benchmark-answer' &&
      e.intersectionRect.width>0 && e.intersectionRect.height>0);
    const timestamp=entry?.presentationTime || entry?.renderTime;
    if(timestamp>=current.start){
      current.paintMs=timestamp-current.start;
      current.paintSource=entry.presentationTime?'presentationTime':'renderTime';
      current.paintRect=entry.intersectionRect.toJSON();
    }
  }
  const paintObserver=globalThis.PerformanceObserver?.supportedEntryTypes?.includes('element')?
    new PerformanceObserver(list=>recordTextPaint(list.getEntries())):null;
  paintObserver?.observe({type:'element'});
  const archivePromise=loadJSON('bench/fixtures/ios.json');
  archivePromise.then(archive=>{
    const m=archive.nativeMeasurements,groups=[m.generation,m.drafting.mtp1,m.drafting.mtp2];
    text('archive-device',[archive.device,m.phone.gpu,archive.checkpoint.file,'iOS '+m.phone.os].join(' · '));
    const rows=m.generation.runs.map(run=>[workloadLabels['gen_mtp0_'+run.prompt+'_greedy']??run.prompt,
      ...groups.map(g=>g.runs.find(r=>r.prompt===run.prompt)?.tps)]);
    rows.push(['Token-weighted',...groups.map(g=>g.tps_weighted)]);
    el('archive-runs').replaceChildren(...rows.map(([name,...rates])=>{
      const tr=document.createElement('tr'),label=document.createElement('th');
      label.scope='row';label.textContent=name;tr.append(label);
      for(const rate of rates){const td=document.createElement('td');td.textContent=rate?.toFixed(2)??'—';tr.append(td);}
      return tr;
    }));
  }).catch(error=>text('archive-device',error.message));
  function setBusy(busy) {
    active=busy; lock(busy);
    for(const id of ['bench-run','bench-suite','bench-mode','bench-back']) el(id).disabled=busy;
    el('bench-stop').disabled=!busy;
  }
  function toggle(open) {
    el('conversation').hidden=open;
    el('benchmark').hidden=!open;
    el(open?'bench-suite':'prompt').focus();
    if(open){
      const panel=el('benchmark'),bounds=panel.getBoundingClientRect();
      if(bounds.top<0 || bounds.bottom>innerHeight)panel.scrollIntoView({block:'start',behavior:'instant'});
    }
  }
  function hashFile(){
    if(digest) return Promise.resolve(digest);
    return new Promise((resolve,reject)=>{
      rejectHash=reject;
      hashWorker=new Worker('./bench/hash-worker.mjs',{type:'module'});
      hashWorker.onmessage=({data})=>{
        if('percent' in data) {text('bench-status','Verifying checkpoint · '+data.percent+'%');return;}
        hashWorker.terminate(); hashWorker=null; rejectHash=null;
        if(data.error) reject(Error(data.error));
        else {digest=data.sha256;resolve(digest);}
      };
      hashWorker.onerror=e=>{hashWorker.terminate();hashWorker=null;rejectHash=null;reject(Error(e.message));};
      hashWorker.postMessage(file);
    });
  }
  async function start({suite=el('bench-suite').value,mode=el('bench-mode').value,checkpointProof}={}) {
    if(active || !meta || !file) throw Error('Load a checkpoint and wait for Ready.');
    toggle(true); setBusy(true); cancelled=false;abort=new AbortController();report=null;
    for(const id of ['bench-json','bench-csv']) el(id).disabled=true;
    text('bench-preview',''); text('bench-summary',''); el('bench-table').hidden=true;el('bench-aggregate').hidden=true;
    try {
      const archive=await archivePromise;
      const names=suite.split(',');
      const jobs=[counting,...archive.jobs,...(names.includes(probe.name)?[probe]:[])];
      const selected=jobs.filter(j=>suite==='all' || names.includes(j.name) || names.includes(j.kind));
      if(!selected.length || !['warm','single','archive'].includes(mode)) throw Error('Unknown benchmark selection.');
      if(checkpointProof && (checkpointProof.name!==file.name || checkpointProof.size!==file.size ||
        Math.abs(checkpointProof.mtime-file.lastModified)>1 || !/^[0-9a-f]{64}$/.test(checkpointProof.sha256)))
        throw Error('Selected file differs from the independently hashed checkpoint.');
      const sha256=checkpointProof?.sha256 ?? await hashFile();
      // The native CPU bundle belongs to one checkpoint, the iPhone archive to the one it measured.
      const compactBundle=await loadJSON('bench/fixtures/compact-cpu.json');
      const compact=sha256===compactBundle.modelSha256?compactBundle:null,archived=sha256===archive.checkpoint.sha256;
      const synthetic=selected.some(j=>j.kind==='synthetic')?await loadJSON('bench/fixtures/whittle-9b-synthetic.json'):null;
      const nativeSynthetic=synthetic?.checkpointSha256===sha256?synthetic:null;
      if(nativeSynthetic && JSON.stringify(nativeRandomIds(4096))!==JSON.stringify(nativeSynthetic.inputs))
        throw Error('The synthetic prompt generator differs from the native sequence.');
      report={schema:1,created:new Date().toISOString(),browser:navigator.userAgent,checkpoint:{name:file.name,bytes:file.size,sha256,hashSource:checkpointProof?'runner file stream':'browser file stream'},
        sourceHashes:await sourceHashes(selected,!!compact),load:meta,archive:archive.archive,archiveSha256:archive.archiveSha256,
        nativeComparison:{device:archive.device,checkpoint:archive.checkpoint,measurements:archive.nativeMeasurements},
        hostThermalState:'unavailable',mode,suite,cooldownSeconds:mode==='archive'?30:0,
        settings:{sampling:'greedy',archivedMtp:0,seed:1,contexts:'per archived job',weightsRetained:true,sessionResetPerRun:true},
        workloads:selected.map(({name,kind,context,thinking,limit,timing,argsSha256})=>({name,kind,context,thinking,limit,timing,argsSha256})),
        firstVisibleMethod:paintObserver?'First Chrome Element Timing presentation or render timestamp for answer text intersecting the viewport.':
          'First foreground animation-frame callback after nonempty answer text intersects the viewport.',
        samples:[],summary:[]};
      window.dispatchEvent(new CustomEvent('whittle-begin',{detail:report}));
      for(const job of selected) {
        let reference;
        if(job.kind==='regression' || (job.source && job.kind!=='synthetic'))
          reference=compact?compact.cases[job.name]:await loadJSON('bench/fixtures/'+job.name+'.json');
        const verifiedInputs=reference?.modelSha256===sha256;
        for(let round=mode==='warm'?0:1;round<=(mode==='warm'?3:1);round++) {
          if(cancelled) throw new DOMException('Cancelled','AbortError');
          if(mode==='archive'){
            text('bench-status',job.name+' · cooling down for 30 seconds');
            await new Promise((resolve,reject)=>{
              const interrupted=()=>{clearTimeout(timer);reject(Error('Cancelled'));};
              const timer=setTimeout(()=>{abort.signal.removeEventListener('abort',interrupted);resolve();},30000);
              abort.signal.addEventListener('abort',interrupted,{once:true});
            });
          }
          const warmup=round===0;
          const label=job.name+' · '+(warmup?'warm-up':'run '+round);
          text('bench-status',label);text('bench-preview','');
          const observed=await new Promise((resolve,reject)=>{
            const answer=document.createElement('span'),output=document.createTextNode('');
            answer.setAttribute('elementtiming','benchmark-answer');answer.append(output);el('bench-preview').replaceChildren(answer);
            current={resolve,reject,label,start:performance.now(),arrivals:[],firstFrame:null,paintMs:null,output,hidden:document.hidden};
            getWorker().postMessage({type:'benchmark',job:{...job,inputIds:verifiedInputs ? reference.inputIds : undefined}});
          });
          const {result,arrivals,firstFrame,paintMs,paintSource,paintRect,completionMs,hidden}=observed;
          const ids=result.tokens;
          function compareIds(expected,actual=ids) {
            if(!expected)return null;
            const mismatch=actual.findIndex((v,i)=>v!==expected[i]);
            return mismatch===-1 && actual.length===expected.length ? 'pass' : 'mismatch at '+(mismatch===-1?actual.length:mismatch);
          }
          let nativeCpuParity=verifiedInputs?compareIds(reference.outputIds):null;
          if(nativeSynthetic && job.kind==='synthetic'){
            const [phase,depth,steps]=job.timing.split(':');
            if(phase==='decode'){
              const expected=depth==='0'?nativeSynthetic.tg128:nativeSynthetic[job.name];
              nativeCpuParity=compareIds(expected?.slice(0,Number(steps)));
            }else if(Object.hasOwn(nativeSynthetic.promptLast,depth)){
              nativeCpuParity=compareIds([nativeSynthetic.promptLast[depth]],[result.lastId]);
            }
          }
          let archivedIosParity=archived?compareIds(job.archiveOutputIds):null;
          const outputText=el('bench-preview').textContent;
          const outputTextSha256=ids.length && job.kind!=='synthetic' ? await digestText(outputText) : null;
          if(job.archiveTextSha256 && archived){
            archivedIosParity=outputTextSha256===job.archiveTextSha256 && ids.length===job.archiveGeneratedCount
              ? 'archived text and count pass' : 'mismatch with archived generation';
          }
          const parity=nativeCpuParity??archivedIosParity??'unverified';
          const row={...result,outputTextSha256,nativeCpuParity,archivedIosParity,name:job.name,kind:job.kind,round,warmup,generatedTokens:ids.length,
            visibleTtftMs:hidden?null:firstFrame,textPaintMs:hidden?null:paintMs,textPaintSource:paintSource??null,textPaintRect:paintRect??null,
            completionMs,tabWasHidden:hidden,arrivalsMs:arrivals,interTokenGapMs:interTokenGaps(arrivals),
            promptTps:result.promptTokens && result.prefillMs>0?1000*result.promptTokens/result.prefillMs:null,
            decodeTps:result.decodeMs>0?1000*ids.length/result.decodeMs:null,
            streamTps:arrivals.length>1?1000*(arrivals.length-1)/(arrivals.at(-1)-arrivals[0]):null,
            inputParity:verifiedInputs || (nativeSynthetic && job.kind==='synthetic')?'pass':'unverified',parity};
          report.samples.push(row);
          report.summary=summarize(report.samples);
          const measured=report.samples.filter(s=>s.kind==='generation' && !s.warmup);
          if(measured.length){
            const tokens=measured.reduce((n,s)=>n+s.generatedTokens,0);
            const ms=measured.reduce((n,s)=>n+s.decodeMs,0);
            report.generationAggregate={runs:measured.length,tokens,decodeMs:ms,
              meanDecodeTps:measured.reduce((n,s)=>n+s.decodeTps,0)/measured.length,tokenWeightedDecodeTps:1000*tokens/ms};
            const accepted=measured.reduce((n,s)=>n+(s.speculation?.accepted??0),0);
            const proposed=measured.reduce((n,s)=>n+(s.speculation?.drafted??0),0);
            text('bench-aggregate',tokens.toLocaleString()+' delivered tokens · '+(1000*tokens/ms).toFixed(2)+' tok/s weighted'+
              (proposed?' · '+accepted.toLocaleString()+' of '+proposed.toLocaleString()+' draft tokens accepted':''));
            el('bench-aggregate').hidden=false;
          }
          el('bench-summary').replaceChildren(...report.summary.filter(s=>s.runs).map(s=>{
            const tr=document.createElement('tr'),m=s.metrics;
            const time=v=>v ? (v.median/1000).toFixed(2)+' s' : '—';
            const measured=report.samples.filter(r=>r.name===s.name&&!r.warmup);
            const parity=measured.map(r=>r.parity);
            const phone=measured.at(-1)?.archivedIosParity;
            const label=parity.some(p=>p.startsWith('mismatch'))?'Mismatch':parity.every(p=>p.includes('pass'))?'Pass':'—';
            for(const v of [workloadLabels[s.name]??s.name,s.runs,time(m.visibleTtftMs),time(m.ttftMs),time(m.completionMs),
              m.promptTps?.median.toFixed(2)??'—',m.decodeTps?.median.toFixed(2)??'—',
              m.p95GapMs?Math.round(m.p95GapMs.median)+' ms':'—',
              phone && measured.at(-1)?.nativeCpuParity?'CPU '+label.toLowerCase()+' · iOS '+(phone.includes('pass')?'pass':'differs'):label]){
              const td=document.createElement('td');td.textContent=v;tr.append(td);
            }
            return tr;
          }));
          el('bench-table').hidden=!el('bench-summary').childElementCount;
          window.dispatchEvent(new CustomEvent('whittle-sample',{detail:row}));
        }
      }
      text('bench-status','Complete');
      return report;
    } catch(e) {
      text('bench-status',cancelled?'Cancelled':e.message);
      throw e;
    } finally {
      setBusy(false);
      for(const id of ['bench-json','bench-csv']) el(id).disabled=!report?.samples.length;
    }
  }
  function stop(){
    cancelled=true;abort?.abort();
    if(hashWorker){hashWorker.terminate();hashWorker=null;rejectHash(new DOMException('Cancelled','AbortError'));rejectHash=null;}
    getWorker()?.postMessage({type:'stop'});
  }
  el('bench-open').onclick=()=>toggle(true);
  el('bench-back').onclick=()=>toggle(false);
  el('bench-run').onclick=()=>start().catch(()=>{});
  el('bench-stop').onclick=stop;
  el('bench-json').onclick=()=>download(JSON.stringify(report,null,2),'application/json','whittle-benchmark.json');
  el('bench-csv').onclick=()=>download(csvReport(report),'text/csv','whittle-benchmark.csv');
  document.addEventListener('visibilitychange',()=>{if(current && document.hidden) current.hidden=true;});
  return {
    start,stop,get loadInfo(){return meta;},get report(){return report;},
    loaded(f,data){file=f;meta=data;digest=null;report=null;},
    error(message){if(current){current.reject(Error(message));current=null;}},
    handle(data) {
      const c=current;
      if(!c || !data.type.startsWith('bench')) return false;
      if(data.type==='benchProgress') text('bench-status',c.label+' · '+data.phase+' '+data.index+' / '+data.total);
      else if(data.type==='benchPiece'){
        const elapsed=performance.now()-c.start;
        c.arrivals.push(elapsed);
        if(data.text) {
          c.output.appendData(data.text);
          if(!paintObserver && c.firstFrame===null && !c.framePending){
            c.framePending=true;
            requestAnimationFrame(()=>{
              if(current!==c || document.hidden)return;
              const range=document.createRange();range.selectNodeContents(c.output);
              const glyph=range.getBoundingClientRect(),clip=el('bench-preview').getBoundingClientRect();
              const pane=el('bench-preview').parentElement.getBoundingClientRect();
              if(Math.max(0,pane.left,clip.left,glyph.left)<Math.min(innerWidth,pane.right,clip.right,glyph.right) &&
                Math.max(0,pane.top,clip.top,glyph.top)<Math.min(innerHeight,pane.bottom,clip.bottom,glyph.bottom))c.firstFrame=performance.now()-c.start;
              c.framePending=false;
            });
          }
        }
        text('bench-status',c.label+' · '+data.count+' tokens');
      } else if(data.type==='benchError'){current=null;c.reject(Error(data.text));}
      else if(data.type==='benchResult'){
        if(paintObserver)recordTextPaint(paintObserver.takeRecords());
        current=null;
        c.resolve({result:data.result,arrivals:c.arrivals,firstFrame:paintObserver?c.paintMs:c.firstFrame,
          paintMs:c.paintMs,paintSource:c.paintSource,paintRect:c.paintRect,hidden:c.hidden,completionMs:performance.now()-c.start});
      }
      return true;
    },
  };
}
