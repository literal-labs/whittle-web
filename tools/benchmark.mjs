// Node 22+ with a local Chrome installation. The server serves a frozen source snapshot.
import {checkChat} from './chat-check.mjs';
import {releaseCheckpoint} from '../checkpoint.mjs';
import {checkInteractiveChat} from './interactive-chat-check.mjs';
import {summarize} from '../bench/report.mjs';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {basename} from 'node:path';
import {createServer} from 'node:http';
import {spawn,execFile} from 'node:child_process';
import {mkdtemp,readFile,writeFile,mkdir,rename,rm,readdir,stat} from 'node:fs/promises';
import {tmpdir,homedir,loadavg,freemem,totalmem} from 'node:os';
import {resolve,dirname,extname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs,promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';

const root=fileURLToPath(new URL('../',import.meta.url));
const {values:opt}=parseArgs({options:{
  model:{type:'string',default:join(homedir(),'whittle-bench/models/whittle-9b.whittlebin')},
  chrome:{type:'string',default:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'},
  engine:{type:'string',default:'auto'},suite:{type:'string',default:'counting'},verify:{type:'string'},
  mode:{type:'string',default:'warm'},diagnose:{type:'boolean',default:false},math:{type:'boolean',default:false},rms:{type:'boolean',default:false},trace:{type:'string'},sweep:{type:'boolean',default:false},qa:{type:'boolean',default:false},interactive:{type:'boolean',default:false},download:{type:'boolean',default:false},paint:{type:'boolean',default:false},headless:{type:'boolean',default:false},out:{type:'string'},profile:{type:'boolean',default:false},
}});
if(opt.paint && !opt.qa)throw Error('--paint requires --qa');
const runnerFiles=opt.interactive?['benchmark.mjs','interactive-chat-check.mjs']:opt.qa?['benchmark.mjs','chat-check.mjs']:['benchmark.mjs'];
const runnerSources=Object.fromEntries(await Promise.all(runnerFiles.map(async name=>[
  'tools/'+name,createHash('sha256').update(await readFile(new URL('./'+name,import.meta.url))).digest('hex')
])));
const trace=opt.trace?JSON.parse(await readFile(opt.trace,'utf8')):undefined;
if(trace)opt.diagnose=true;
if(opt.sweep){opt.diagnose=true;opt.profile=true;opt.engine='kernel-sweep';}
const model=resolve(opt.model);
async function displayState(){
  if(opt.headless)return 'headless';
  if(process.platform!=='darwin')return 'unknown';
  try{
    const {stdout}=await promisify(execFile)('/usr/sbin/ioreg',['-n','Root','-d1'],{maxBuffer:4*1024*1024});
    return /"CGSSessionScreenIsLocked"=Yes/.test(stdout)?'locked':'unlocked';
  }catch{return 'unknown';}
}
const initialDisplay=await displayState();
const hostSnapshot=()=>({loadAverage:loadavg(),availableHostMemoryBytes:freemem(),totalHostMemoryBytes:totalmem()});
const hostStart=hostSnapshot();
let checkpointProof;
if(!opt.math && !opt.rms){
const before=await stat(model);
const digest=createHash('sha256');
for await(const chunk of createReadStream(model)) digest.update(chunk);
const after=await stat(model);
if(before.mtimeMs!==after.mtimeMs || before.ino!==after.ino || before.size!==after.size)
  throw Error('Checkpoint changed while hashing');
checkpointProof={sha256:digest.digest('hex'),name:basename(model),size:after.size,mtime:Math.trunc(after.mtimeMs)};
}
if(opt.download && checkpointProof?.sha256!==releaseCheckpoint.sha256)
  throw Error('--download requires the Whittle 9B release checkpoint.');
let checkpointRequests=0;
const output=resolve(opt.out??join(root,'bench/results',new Date().toISOString().replaceAll(':','-')+'.json'));
await mkdir(dirname(output),{recursive:true});
try {await stat(output); throw Error('Output already exists: '+output);} catch(e){if(e.code!=='ENOENT') throw e;}
const snapshot=new Map();
async function snapshotDir(dir){
  for(const e of await readdir(join(root,dir),{withFileTypes:true})){
    const path=join(dir,e.name);
    if(e.isDirectory() && ['bench','assets','bench/fixtures','kernels'].includes(path)) await snapshotDir(path);
    if(e.isFile() && /\.(mjs|json|html|css|svg|png|woff2|wasm|gz)$/.test(e.name)) snapshot.set('/'+path,await readFile(join(root,path)));
  }
}
await snapshotDir('');
const types={'.mjs':'text/javascript','.json':'application/json','.html':'text/html','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.wasm':'application/wasm'};
const server=createServer((req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname;
  if(opt.download && path==='/checkpoints/whittle-9b.whittlebin' && req.method==='GET'){
    checkpointRequests++;
    res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':checkpointProof.size,'Cache-Control':'no-store'});
    const stream=createReadStream(model);stream.on('error',error=>res.destroy(error));res.on('close',()=>stream.destroy());stream.pipe(res);return;
  }
  const key=path==='/'?'/index.html':path, data=snapshot.get(key);
  res.writeHead(data?200:404,{'Content-Type':types[extname(key)]??'text/plain','Cache-Control':'no-store'});
  res.end(data);
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const url=new URL('http://localhost:'+server.address().port+'/');
const knownChecks={
  'f5c58975ec36d91fa561ee1636d41455ddd26970a9ac1f507afbc1fad0424d33':'dovetail-4',
  '10983aac71a78452dae9380f161e6a3a9adb54a9d2afc9aece42ede6d2a09331':'whittle-9b',
};
url.search=new URLSearchParams({verify:opt.diagnose?'':opt.verify??knownChecks[checkpointProof?.sha256]??'',engine:opt.engine,...(opt.profile?{profile:'1'}:{})});
const profile=await mkdtemp(join(tmpdir(),'whittle-bench-'));
const chrome=spawn(opt.chrome,[...(opt.headless?['--headless=new','--enable-gpu']:[]),'--user-data-dir='+profile,'--remote-debugging-port=0','--no-first-run','--no-default-browser-check',url.href],{stdio:'ignore'});
let socket,seq=0,closed=false,lastProgress=0;
const calls=new Map(), observations=[];
let reportHeader,browserMeta;
const browserRequests=[];
chrome.on('error',e=>{closed=e;});
chrome.on('exit',()=>{closed=true;});
function signal(){chrome.kill('SIGTERM');}
process.once('SIGINT',signal);process.once('SIGTERM',signal);
async function rpc(method,params={},sessionId){
  if(closed || socket?.readyState!==WebSocket.OPEN)throw Error('Chrome disconnected before '+method);
  const id=++seq;
  const p=new Promise((ok,no)=>calls.set(id,{ok,no}));
  socket.send(JSON.stringify({method,params,id,sessionId}));
  return p;
}
async function save(path,value){
  await writeFile(path+'.tmp',JSON.stringify(value,null,2)+'\n');
  await rename(path+'.tmp',path);
}
let writes=Promise.resolve();
try{
  let portInfo;
  for(let i=0;i<200&&!closed;i++){try{portInfo=await readFile(join(profile,'DevToolsActivePort'),'utf8');break;}catch{await delay(100);}}
  if(!portInfo) throw Error('Chrome failed to open its temporary profile.');
  const [port,path]=portInfo.split('\n');
  socket=new WebSocket('ws://127.0.0.1:'+port+path);
  await new Promise((ok,no)=>{socket.onopen=ok;socket.onerror=no;});
  socket.onclose=()=>{for(const {no} of calls.values()) no(Error('Chrome disconnected'));calls.clear();};
  socket.onmessage=({data})=>{
    const m=JSON.parse(data),wait=calls.get(m.id);
    if(opt.interactive && m.method==='Network.requestWillBeSent'){
      const req=m.params.request,origin=new URL(req.url);
      if(['https:','http:'].includes(origin.protocol))browserRequests.push({origin:origin.origin,path:origin.pathname,query:origin.search,method:req.method,body:!!req.hasPostData});
    }
    if(opt.interactive && m.method==='Target.attachedToTarget' && m.params.waitingForDebugger){
      const workerSession=m.params.sessionId;
      void rpc('Network.enable',{},workerSession).finally(()=>rpc('Runtime.runIfWaitingForDebugger',{},workerSession)).catch(()=>{});
    }
    if(wait){calls.delete(m.id);if(m.error)wait.no(Error(m.error.message));else wait.ok(m.result);}
    if(m.method==='Runtime.bindingCalled' && m.params.name==='recordWhittleProgress' && Date.now()-lastProgress>20000){
      lastProgress=Date.now();console.log(m.params.payload);
    }
    if(m.method==='Runtime.bindingCalled' && m.params.name==='recordWhittleHeader')reportHeader=JSON.parse(m.params.payload);
    if(m.method==='Runtime.bindingCalled' && m.params.name==='recordWhittleSample'){
      const row=JSON.parse(m.params.payload);
      row.hostAfter=hostSnapshot();
      if(initialDisplay==='locked'||initialDisplay==='headless')row.visibleTtftMs=null;
      observations.push(row);
      console.log(row.name,row.round,row.warmup?'warm-up':'timed',row.promptTps?.toFixed(2),row.decodeTps?.toFixed(2),row.parity);
      const partial={...reportHeader,...browserMeta,model,engine:opt.engine,suite:opt.suite,mode:opt.mode,
        samples:observations.slice(),summary:summarize(observations),incomplete:true};
      writes=writes.then(()=>save(output+'.partial',partial));
    }
  };
  let target;
  while(!target){
    target=(await rpc('Target.getTargets')).targetInfos.find(t=>t.type==='page'&&t.url.startsWith(url.origin));
    if(!target)await delay(100);
  }
  const {sessionId}=await rpc('Target.attachToTarget',{targetId:target.targetId,flatten:true});
  const page=(method,params)=>rpc(method,params,sessionId);
  async function evaluate(expression){
    const r=await page('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);
    return r.result.value;
  }
  if(opt.interactive){
    await page('Network.enable',{});
    await page('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:true});
  }
  await page('Page.bringToFront',{});
  while(!await evaluate('!!window.whittleBenchmark')) await delay(100);
  await page('Runtime.enable',{});
  await page('Runtime.addBinding',{name:'recordWhittleSample'});
  await page('Runtime.addBinding',{name:'recordWhittleHeader'});
  await evaluate("addEventListener('whittle-begin',e=>recordWhittleHeader(JSON.stringify(e.detail)))");
  browserMeta={chrome:(await rpc('Browser.getVersion')).product,gpu:(await rpc('SystemInfo.getInfo')).gpu.devices,
    hostDisplay:{start:initialDisplay},automation:{headless:opt.headless,profile:'fresh temporary',platform:process.platform,arch:process.arch}};
  await page('Runtime.addBinding',{name:'recordWhittleProgress'});
  await evaluate(`new MutationObserver(()=>{const now=performance.now();
    if(now-(window.lastProgressSent??0)>15000){window.lastProgressSent=now;recordWhittleProgress(document.querySelector('#bench-status').textContent);}
  }).observe(document.querySelector('#bench-status'),{childList:true}) && true`);
  await evaluate("addEventListener('whittle-sample',e=>recordWhittleSample(JSON.stringify(e.detail)))");
  let result;
  if(opt.math || opt.rms){
    result=await evaluate(`(async()=>{
      const adapter=await navigator.gpu.requestAdapter({powerPreference:'high-performance'});
      if(!adapter || adapter.info.isFallbackAdapter)throw Error('Hardware WebGPU required');
      const device=await adapter.requestDevice({requiredFeatures:${opt.rms?"['subgroups','timestamp-query']":"[]"}});
      if(${opt.rms}){
        try{
          if(adapter.info.subgroupMinSize!==32 || adapter.info.subgroupMaxSize!==32)throw Error('Expected 32-lane hardware');
          const {rmsSweep}=await import('./bench/rms-sweep.mjs');
          return {rows:await rmsSweep(device),samples:[],adapter:adapter.info.vendor};
        }finally{device.destroy();}
      }
      const {checkMath}=await import('./bench/math-check.mjs');
      try{return {math:await checkMath(device),samples:[],adapter:adapter.info.vendor};}
      finally{device.destroy();}
    })()`);
  } else {
  if(opt.diagnose)await evaluate(`(()=>{
    const native=Worker.prototype.postMessage;
    Worker.prototype.postMessage=function(...args){
      if(args[0]?.type==='load'){window.diagnosticWorker=this;Worker.prototype.postMessage=native;}
      return native.apply(this,args);
    };
  })()`);
  if(opt.download)await evaluate("document.querySelector('#download').click()");
  else {
    const {root:doc}=await page('DOM.getDocument',{});
    const {nodeId}=await page('DOM.querySelector',{nodeId:doc.nodeId,selector:'#file'});
    await page('DOM.setFileInputFiles',{nodeId,files:[model]});
  }
  let last='';
  while(true){
    const [status,ready]=await evaluate("[document.querySelector('#status').textContent,!document.querySelector('#prompt').disabled]");
    if(last!==status){console.log(status);last=status;}
    if(ready)break;
    if(status.includes('retry'))throw Error(status);
    await delay(500);
  }
  const load=await evaluate('window.whittleBenchmark.loadInfo');
  if(load.adapter.isFallbackAdapter)throw Error('Chrome selected a software fallback adapter.');
  if(process.platform==='darwin' && process.arch==='arm64' && opt.headless && load.adapter.vendor!=='apple')
    throw Error('Headless Chrome did not select the Apple GPU.');
  result=opt.interactive?await evaluate('('+checkInteractiveChat.toString()+')()'):opt.qa?await evaluate('('+checkChat.toString()+')('+JSON.stringify(checkpointProof)+','+opt.paint+')'):opt.diagnose?await evaluate(`new Promise((resolve,reject)=>{
    diagnosticWorker.addEventListener('message',({data})=>{
      if(data.type==='diagnostic')resolve({rows:data.rows,math:data.math,samples:[]});
      if(data.type==='fatal'||data.type==='error')reject(Error(data.text));
    });
    diagnosticWorker.postMessage({type:'diagnose',trace:${JSON.stringify(trace)??'null'},sweep:${opt.sweep}});
  })`):await evaluate('window.whittleBenchmark.start('+JSON.stringify({suite:opt.suite,mode:opt.mode,checkpointProof})+')');
  if(opt.interactive){
    if(!browserRequests.length)throw Error('The browser did not report any network events for the private-chat check.');
    const invalid=browserRequests.find(r=>{
      const pageRequest=r.path==='/'&&r.query===url.search;
      const asset=snapshot.has(r.path)&&(!r.query || (['/chat.mjs','/style.css'].includes(r.path)&&/^\?v=release-\d+$/.test(r.query)));
      const otherFile=!r.query&&['/favicon.ico','/checkpoints/whittle-9b.whittlebin'].includes(r.path);
      return r.origin!==url.origin || r.method!=='GET' || r.body || !(pageRequest||asset||otherFile);
    });
    if(invalid)throw Error('Unexpected network request during private chat: '+JSON.stringify(invalid));
    result.chatNetwork={requests:browserRequests.length,origin:url.origin,paths:[...new Set(browserRequests.map(r=>r.path))].sort(),otherOrigins:0,uploadedBodies:0};
  }
  if(opt.download){
    const cached=await evaluate("import('./checkpoint.mjs').then(m=>m.hasCachedCheckpoint())");
    if(!cached || checkpointRequests!==1)throw Error('Expected one verified, locally cached checkpoint download.');
    result.download={verified:true,cached,requests:checkpointRequests,bytes:checkpointProof.size};
  }
  result.load??=load;
  if(opt.paint)result.textPaintMethod='First nonempty answer text with a nonzero intersection, timed by Chrome Element Timing on a dedicated answer block. Headless runs measure the browser compositor.';
  result.checkpoint??=checkpointProof;
  }
  result.sourceHashes??=Object.fromEntries([...snapshot].filter(([key])=>key.endsWith('.mjs') || key.startsWith('/kernels/') ||
    key.startsWith('/assets/') || key==='/index.html' || key==='/style.css')
    .map(([key,bytes])=>[key.slice(1),createHash('sha256').update(bytes).digest('hex')]));
  result.automation={headless:opt.headless,profile:'fresh temporary',platform:process.platform,arch:process.arch,runnerSources,
    checkpointReadBeforeLaunch:!!checkpointProof,osFileCache:'uncontrolled'};
  result.chrome=(await rpc('Browser.getVersion')).product;
  result.viewport=await evaluate('({width:innerWidth,height:innerHeight,devicePixelRatio,visible:document.visibilityState})');
  const info=await rpc('SystemInfo.getInfo');
  result.gpu=info.gpu.devices;
  result.host={start:hostStart,end:hostSnapshot()};
  for(const [i,s] of result.samples.entries())if(observations[i])s.hostAfter=observations[i].hostAfter;
  const finalDisplay=await displayState();
  result.hostDisplay={start:initialDisplay,end:finalDisplay};
  if([initialDisplay,finalDisplay].some(state=>state==='locked'||state==='headless')){
    for(const s of result.samples)s.visibleTtftMs=null;
    for(const r of result.runs??[])r.firstFrameMs=null;
    if(result.summary)result.summary=summarize(result.samples);
  }
  await writes;
  await save(output,result);
  await rm(output+'.partial',{force:true});
  console.log('Saved',output);
  if(result.samples.some(s=>s.parity.startsWith('mismatch')))process.exitCode=2;
  if(trace?.expected && result.rows.some(row=>Object.keys(row.counts).length))process.exitCode=2;
} finally {
  await writes;
  socket?.close();
  if(!closed)chrome.kill('SIGTERM');
  if(!closed)await Promise.race([new Promise(r=>chrome.once('exit',r)),delay(5000)]);
  server.close();
  if(closed)await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:100});
}
