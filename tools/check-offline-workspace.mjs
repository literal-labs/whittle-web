// Node 22+, Chrome with hardware WebGPU, the release checkpoint and shipped ZIMs.
// Runs in a disposable profile against a dedicated local origin, then stops that origin.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createWriteStream,mkdirSync} from 'node:fs';
import {mkdtemp,readFile,rm,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {defaultModel,findChrome} from './paths.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {checkTrainJourney,checkDocumentCases,checkDocumentPreviews} from '../tests/browser/check-private-chat.mjs';
import {exampleQuestions,checkExample,checkStarterButtons} from '../tests/browser/check-example-matrix.mjs';
import {checkFileJourney} from '../tests/browser/check-file-journey.mjs';
import {checkConversations} from '../tests/browser/check-conversations.mjs';
import {trainFiles} from '../src/documents/document-sources.mjs';
import {files,revision} from '../offline-manifest.mjs';
import {checkInteractiveChat} from '../tests/browser/interactive-chat-check.mjs';
import {checkStreamingMarkdown} from '../tests/browser/check-markdown.mjs';
import {checkWikipediaChat,checkFileAndWikipedia,checkCalendarChat} from '../tests/browser/check-wikipedia-chat.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const {values:opt}=parseArgs({options:{
  chrome:{type:'string'},
  model:{type:'string',default:defaultModel()},
  checks:{type:'string',default:'train,documents,previews,wikipedia,design'},out:{type:'string'},
  'saved-model':{type:'boolean',default:false},'matrix-cases':{type:'string'},
  // The date the system prompt gives: a Thursday, fixed so that runs on different days agree.
  today:{type:'string',default:'2026-11-26'},
  // Reply i of the run samples with seed+i (chat.mjs), so a run can be replayed.
  seed:{type:'string',default:'1'}
}});
assert.match(opt.seed,/^[1-9]\d*$/,'--seed takes a positive integer');
const checks=new Set(opt.checks.split(','));
const profile=await mkdtemp(join(tmpdir(),'whittle-workspace-'));
const server=spawn('python3',['tools/serve.py','--port','0','--model',resolve(opt.model)],{cwd:root,stdio:['ignore','pipe','ignore']});
const serverExit=new Promise(ok=>server.once('exit',ok));
const port=await new Promise((ok,no)=>{server.stdout.on('data',s=>{const m=/localhost:(\d+)/.exec(s);if(m)ok(m[1]);});server.once('exit',()=>no(Error('Local test origin exited before opening a port')));});
const url='http://localhost:'+port+'/';
// Chrome's own output goes to a log beside the report, so a crash leaves evidence.
mkdirSync(opt.out??profile,{recursive:true});
const chromeLog=createWriteStream(join(opt.out??profile,'chrome.log'),{flags:'a'});
const chrome=spawn(findChrome(opt.chrome),['--headless=new','--enable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:['ignore','pipe','pipe']});
chrome.stdout.pipe(chromeLog,{end:false});chrome.stderr.pipe(chromeLog,{end:false});
let chromeEnded=null;
const chromeExit=new Promise(ok=>chrome.once('exit',(code,signal)=>{chromeEnded=signal?'signal '+signal:'code '+code;ok();}));
async function until(fn,description){
  const end=Date.now()+180000;
  while(Date.now()<end){const value=await fn();if(value)return value;await delay(100);}
  throw Error('Timed out waiting for '+description);
}
let socket;
let offline=false;
const report={shellRevision:revision,seed:Number(opt.seed),checks:{},errors:[],externalRequests:[],unexpectedRequests:[],offlineRequests:0};
async function checkPage(){
  const [debugPort,path]=(await until(()=>readFile(join(profile,'DevToolsActivePort'),'utf8').catch(()=>null),'Chrome')).trim().split('\n');
  socket=new WebSocket('ws://127.0.0.1:'+debugPort+path);
  await new Promise((ok,no)=>{socket.onopen=ok;socket.onerror=no;});
  let seq=0;
  const pending=new Map();
  // A call that gets no reply fails rather than waiting for ever: longer than the
  // slowest single check (a matrix case allows four minutes).
  const RPC_TIMEOUT=6*60*1000;
  function rpc(method,params={},sessionId){return new Promise((ok,no)=>{
    const id=++seq;
    const timer=setTimeout(()=>{pending.delete(id);no(Error('No reply from Chrome to '+method+' in '+RPC_TIMEOUT/60000+' minutes'));},RPC_TIMEOUT);
    pending.set(id,{ok:v=>{clearTimeout(timer);ok(v);},no:e=>{clearTimeout(timer);no(e);}});
    socket.send(JSON.stringify({id,method,params,sessionId}));
  });}
  // If Chrome or its connection goes away, every waiting call fails with the reason.
  socket.onclose=async()=>{
    await Promise.race([chromeExit,delay(2000)]);
    const why=Error('Chrome connection closed'+(chromeEnded?' (Chrome exited with '+chromeEnded+')':'')+'; see chrome.log');
    for(const p of pending.values())p.no(why);pending.clear();
  };
  socket.onmessage=({data})=>{
    const m=JSON.parse(data),p=pending.get(m.id);
    if(p){pending.delete(m.id);if(m.error)p.no(Error(m.error.message));else p.ok(m.result);return;}
    if(m.method==='Runtime.exceptionThrown')report.errors.push(m.params.exceptionDetails.exception?.description??m.params.exceptionDetails.text);
    if(m.method==='Network.requestWillBeSent'||m.method==='Network.webSocketCreated'){
      const u=m.params.request?.url??m.params.url;
      if(/^(https?|wss?):/.test(u)){
        const address=new URL(u);
        if(address.origin!==new URL(url).origin)report.externalRequests.push(u);
        if(offline){
          report.offlineRequests++;
          const path=address.pathname.slice(1)||'index.html',method=m.params.request?.method;
          // The page itself may carry the run's ?seed= (the worker serves index.html for any search).
          const search=path==='index.html'?/^\?(?:seed=\d+(?:&today=\d{4}-\d\d-\d\d)?|v=release-\d+)$/:/^\?v=release-\d+$/;
          if(!Object.hasOwn(files,path)||method!=='GET'||address.search&&!search.test(address.search))report.unexpectedRequests.push({method,path});
        }
      }
    }
    if(m.method==='Target.attachedToTarget'){
      const id=m.params.sessionId;
      void Promise.all([rpc('Network.enable',{},id),rpc('Runtime.enable',{},id)]).catch(()=>{});
    }
  };
  const {targetInfos}=await rpc('Target.getTargets');
  const {sessionId}=await rpc('Target.attachToTarget',{targetId:targetInfos.find(t=>t.type==='page').targetId,flatten:true});
  const page=(method,params)=>rpc(method,params,sessionId);
  const ev=async expression=>{
    const r=await page('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);
    return r.result.value;
  };
  const click=id=>ev('document.getElementById('+JSON.stringify(id)+').click()');
  const wait=expr=>until(()=>ev(expr),expr);
  async function input(selector,path){
    const {root}=await page('DOM.getDocument'),{nodeId}=await page('DOM.querySelector',{nodeId:root.nodeId,selector});
    await page('DOM.setFileInputFiles',{nodeId,files:[path]});
  }
  await page('Network.enable');await page('Runtime.enable');
  await page('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true});
  await page('Page.navigate',{url});await wait("document.getElementById('offline-status')?.textContent.includes('App saved')");
  const wantsPacks=['matrix','wikipedia','mixed','calendar'].some(check=>checks.has(check));
  if(wantsPacks&&!checks.has('starters')){
    await ev("document.querySelector('[data-wikipedia]').click()");
    for(const [id,name] of [['physics','wikipedia_en_physics_mini_2026-10.zim'],['top','wikipedia_en_top_mini_2026-09.zim']]){
      if(!checks.has('matrix')&&!checks.has('wikipedia')&&id!=='top')continue;
      await input('#wiki-import-file',join(root,'knowledge',name));
      // Saved and indexed: while an edition indexes, its main button cancels indexing.
      await wait("!!document.querySelector('[data-pack="+id+"][data-saved=true][data-busy=false]')");
      if(id!=='top'||(!checks.has('train')&&!checks.has('mixed')&&!checks.has('calendar')))await ev("document.querySelector('[data-pack="+id+"] input').click()");
    }
    await ev("document.querySelector('#wiki-library [data-close]').click()");
  }
  if(opt['saved-model']){
    await click('download');await wait("!document.getElementById('prompt').disabled");
    await wait("document.getElementById('offline-status').textContent.includes('App and model saved')");
  }
  server.kill();await serverExit;await assert.rejects(fetch(url));offline=true;
  await page('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
  await page('Page.navigate',{url:'about:blank'});await wait("location.href==='about:blank'");
  await page('Page.navigate',{url:url+'?seed='+opt.seed+'&today='+opt.today+'#challenge'});await wait("document.getElementById('offline-status')?.textContent.includes('saved')");
  if(checks.size===1&&checks.has('shell')){
    assert(await ev('!navigator.onLine && !!navigator.serviceWorker.controller'));
    await click('device-check');assert(await ev("document.getElementById('device-dialog').open"));await click('device-close');
    await ev("document.querySelector('[data-wikipedia]').click()");
    assert.equal(await ev("document.querySelectorAll('#wiki-packs .wiki-primary').length"),2);
    assert(await ev("document.getElementById('wiki-library').open"));
    const hashes=await ev("import('./bench/panel.mjs').then(m=>m.sourceHashes([],true))");
    assert(Object.keys(hashes).length>0);
    for(const [path,hash] of Object.entries(hashes))assert.equal(hash,files[path],path);
    report.checks.benchmarkSourceHashes=Object.keys(hashes).length;
    report.checks.shell='Offline landing page, device dialog and both Wikipedia editions';
    return;
  }
  if(opt['saved-model'])await click('download');else await input('#file',resolve(opt.model));
  await wait("!document.getElementById('prompt').disabled");
  report.runtime=await ev("document.getElementById('runtime').textContent");
  report.originOffline=true;report.browserOffline=await ev('!navigator.onLine');assert(report.browserOffline);
  report.cachedShell=await ev("caches.keys().then(keys=>keys.find(k=>k.startsWith('whittle-shell:')))");assert(report.cachedShell.endsWith(revision));
  report.browser=(await rpc('Browser.getVersion')).product;
  report.modelSource=opt['saved-model']?'Saved model reopened':'Local checkpoint file';
  console.log('Origin stopped. Chat ready:',report.runtime);
  async function run(name,fn,...args){
    report.checks[name]=await ev('('+fn.toString()+')(...'+JSON.stringify(args)+')');
    console.log(name,report.checks[name]?.failures?.length?'failed':'passed');
  }
  async function shot(name){
    if(!opt.out)return;
    await mkdir(join(opt.out,'screens'),{recursive:true});await delay(150);
    const png=await page('Page.captureScreenshot',{format:'png'});
    await writeFile(join(opt.out,'screens',name+'.png'),Buffer.from(png.data,'base64'));
  }
  if(checks.has('starters')){
    const rows=report.checks.liveStarters=[];
    async function starter(example,packs,tools,thinking,hasFiles){
      const row={example,packs,tools,thinking,files:hasFiles,entry:'starter'};
      const result=await ev('('+checkExample.toString()+')(...'+JSON.stringify([row,exampleQuestions[example],trainFiles])+')');
      rows.push(result);assert.deepEqual(result.failures,[],JSON.stringify(result));console.log('Starter passed',example,packs);
    }
    await click('reset');
    await ev("document.querySelector('#log .more-examples').open=true;document.querySelector('#log [data-wiki-starter]').click()");
    assert(await ev("document.querySelector('#wiki-library').open&&[...document.querySelectorAll('.wiki-primary')].every(b=>b.textContent.includes('Download'))"));
    await ev("document.querySelector('#wiki-library [data-close]').click()");
    report.checks.emptyLibrary='Both editions offered for download';
    await starter('think',0,false,true,false);await starter('calc',0,true,false,false);
    await starter('file',0,true,false,true);await starter('train',0,true,true,true);
    for(const [id,name,packs] of [['physics','wikipedia_en_physics_mini_2026-10.zim',1],['top','wikipedia_en_top_mini_2026-09.zim',3]]){
      await click('wiki-source-button');await input('#wiki-import-file',join(root,'knowledge',name));
      // Saved and indexed: while an edition indexes, its main button cancels indexing.
      await wait("!!document.querySelector('[data-pack="+id+"][data-saved=true][data-busy=false]')");
      await ev("document.querySelector('#wiki-library [data-close]').click()");
      await starter(id,packs,true,false,false);
    }
    await click('wiki-source-button');
    await ev("document.querySelector('[aria-label=\"Remove Physics from this device\"]').click();document.querySelector('[aria-label=\"Confirm removal of Physics\"]').click()");
    await wait("document.querySelector('[data-pack=physics]').dataset.saved==='false'");
    await ev("document.querySelector('#wiki-library [data-close]').click()");
    await starter('top',2,true,false,false);
    if(wantsPacks){
      await click('wiki-source-button');await input('#wiki-import-file',join(root,'knowledge','wikipedia_en_physics_mini_2026-10.zim'));
      await wait("!!document.querySelector('[data-pack=physics][data-saved=true][data-busy=false]')");
      await ev("document.querySelector('[data-pack=physics] input').click();document.querySelector('#wiki-library [data-close]').click()");
    }
    await click('reset');
  }
  if(checks.has('file-journey')){
    await run('fileJourney',checkFileJourney);
    await click('reset');
    await ev(`(() => {
      const transfer=new DataTransfer();
      transfer.items.add(new File(['Stationery invoice\\nTotal due: £42\\nPayment due: 16 April'],'Stationery.txt'));
      const input=document.querySelector('#document-file');input.files=transfer.files;input.dispatchEvent(new Event('change'));
    })()`);
    await wait("!document.querySelector('#file-questions').hidden");
    report.checks.suggestionLayout=[];
    for(const width of [390,1280]){
      await page('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
      const metrics=await ev(`(() => {
        const button=document.querySelector('#file-questions button');button.focus();
        const box=button.getBoundingClientRect();
        return {width:innerWidth,scroll:document.documentElement.scrollWidth,height:box.height,visible:box.left>=0&&box.right<=innerWidth,focus:document.activeElement===button};
      })()`);
      assert(metrics.scroll<=width&&metrics.visible&&metrics.focus&&metrics.height>=44);
      report.checks.suggestionLayout.push(metrics);await shot('file-questions-'+width);
    }
    await page('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});
    await page('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    await wait("document.querySelector('#log .message[data-role=user]')");
    await wait("!document.querySelector('#prompt').disabled");
    assert.match(await ev("document.querySelector('#log .message:last-child > .answer').textContent"),/£42/);
    await click('reset');await page('Emulation.clearDeviceMetricsOverride');
  }
  if(checks.has('conversations')){
    await run('conversations',checkConversations,0);
    await run('alternateConversation',checkConversations,1);
  }
  if(checks.has('matrix')){
    report.checks.buttons=await ev('('+checkStarterButtons.toString()+')('+JSON.stringify(exampleQuestions)+')');
    assert(report.checks.buttons.every(row=>!row.failures.length),JSON.stringify(report.checks.buttons.filter(r=>r.failures.length)));
    const rows=report.checks.examples=[];
    const subset=opt['matrix-cases']?JSON.parse(await readFile(opt['matrix-cases'],'utf8')):null;
    for(const packs of [1,0,2,3])for(const tools of [false,true])for(const thinking of [false,true])for(const hasFiles of [false,true]){
      for(const [example,question] of Object.entries(exampleQuestions)){
        const row={example,packs,tools,thinking,files:hasFiles};
        if(subset&&!subset.some(s=>Object.keys(row).every(k=>row[k]===s[k])))continue;
        const result=await ev('('+checkExample.toString()+')(...'+JSON.stringify([row,question,trainFiles])+')');
        rows.push(result);
        console.log(rows.length,JSON.stringify(row),result.failures.join(', ')||'passed');
        if(opt.out){
          await mkdir(opt.out,{recursive:true});
          await writeFile(join(opt.out,'checks.json'),JSON.stringify(report,null,2)+'\n');
        }
      }
    }
    assert.equal(rows.length,subset?.length??192,'Missing matrix cases');
    assert.equal(rows.filter(r=>r.failures.length).length,0,'Example matrix has failed cases');
  }
  if(checks.has('design')){
    await wait("!document.querySelector('.handoff-overlay,.chat-arriving,.handoff-prepare')");
    for(const width of [390,1280]){
      await page('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
      assert(await ev("document.getElementById('prompt').scrollHeight<=document.getElementById('prompt').clientHeight+1"),'Suggested question is clipped');
      await shot('sample-ready-'+width);
    }
  }
  if(checks.has('train')){
    if(checks.has('wikipedia')){
      report.trainWikiSelection=await ev("document.getElementById('wiki-source-button').textContent");
      assert.match(report.trainWikiSelection,/Top articles/);
    }
    await run('train',checkTrainJourney,false);
    if(checks.has('design')){
      for(const width of [390,1280]){
        await page('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
        await ev("document.querySelector('#log .message:last-child .answer .doc-citation[title*=Fares]').click()");
        await shot('evidence-'+width);await click('reader-close');
        await click('chat-art');await shot('inspector-'+width);await click('inspect-close');
        await shot('answer-'+width);
      }
    }
    await click('reset');await run('trainThinking',checkTrainJourney,true);
  }
  if(checks.has('mixed')||checks.has('train')&&checks.has('wikipedia'))await run('fileAndWikipedia',checkFileAndWikipedia);
  if(checks.has('calendar')||checks.has('wikipedia')&&checks.has('train'))await run('calendar',checkCalendarChat);
  if(checks.has('interactive')){
    await click('reset');await run('interactive',checkInteractiveChat);
  }
  if(checks.has('previews'))await run('previews',checkDocumentPreviews);
  if(checks.has('documents'))await run('documents',checkDocumentCases);
  if(checks.has('wikipedia')){
    await click('reset');await click('wiki-source-button');
    for(const id of ['physics','top'])await ev("(()=>{const box=document.querySelector('[data-pack="+id+"] input');if(!box.checked)box.click()})()");
    await ev("document.querySelector('#wiki-library [data-close]').click()");
    await run('wikipedia',checkWikipediaChat,true);await click('reset');await run('wikipediaDirect',checkWikipediaChat,false);
  }
  if(checks.has('design')){
    report.checks.markdown=await ev("(async()=>{const {createAnswer}=await import('./src/chat/markdown-view.mjs');return ("+checkStreamingMarkdown.toString()+")()})()");
    await ev("if(!document.getElementById('reset').disabled)document.getElementById('reset').click()");
    await ev("document.querySelector('[data-challenge]').click()");
    report.checks.design=[];
    for(const width of [320,390,768,1280]){
      await page('Emulation.setDeviceMetricsOverride',{width,height:width<500?800:900,deviceScaleFactor:1,mobile:false});
      await ev("document.querySelector('#source-chips button:last-child').focus()");
      for(const type of ['keyDown','keyUp'])await page('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',text:type==='keyDown'?'\r':'',windowsVirtualKeyCode:13});
      await wait("document.querySelector('#source-reader').open");
      const metrics=await ev("({width:innerWidth,page:document.documentElement.scrollWidth,dialog:document.querySelector('#source-reader').getBoundingClientRect().toJSON(),focus:document.activeElement.id})");
      assert(metrics.page<=width&&metrics.dialog.x>=0&&metrics.dialog.right<=width);
      await shot('reader-'+width);
      await page('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
      await page('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
      await wait("!document.getElementById('source-reader').open");
      metrics.focusRestored=await ev("document.activeElement.matches('.source-chip')");assert(metrics.focusRestored);
      metrics.layout='Modal preview';
      report.checks.design.push(metrics);
    }
  }
  if(checks.has('design')){
    await page('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    const pixels="(()=>{const c=document.getElementById('pixels'),s=document.createElement('canvas');s.width=c.width;s.height=c.height;s.getContext('2d').drawImage(c,0,0);return s.toDataURL()})()";
    await delay(250);const still=await ev(pixels);await delay(400);assert.equal(await ev(pixels),still);report.checks.reducedMotion='Stationary W';
    const contrast=await ev(`(()=>{
      const luminance=rgb=>{const c=rgb.match(/[0-9.]+/g).slice(0,3).map(x=>Number(x)/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4);return .2126*c[0]+.7152*c[1]+.0722*c[2];};
      document.querySelector('#source-chips button:last-child').click();
      const cases=[document.querySelector('#reader-pages td'),document.querySelector('#reader-pages thead th'),document.querySelector('#reader-close')];
      const scores=cases.map(n=>{const color=getComputedStyle(n).color;let node=n,bg;do{bg=getComputedStyle(node).backgroundColor;node=node.parentElement;}while(node&&bg==='rgba(0, 0, 0, 0)');const a=luminance(color),b=luminance(bg);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);});document.getElementById('reader-close').click();return scores;
    })()`);
    assert(contrast.every(n=>n>=4.5));report.checks.readerTextContrast=contrast;
  }
}
try{
  await checkPage();
  assert.deepEqual(report.errors,[]);assert.deepEqual(report.externalRequests,[]);assert.deepEqual(report.unexpectedRequests,[]);
  if(opt.out){await mkdir(opt.out,{recursive:true});await writeFile(join(opt.out,'checks.json'),JSON.stringify(report,null,2)+'\n');}
  else console.log(JSON.stringify(report,null,2));
  for(const name of ['conversations','alternateConversation']){
    if(report.checks[name])assert.deepEqual(report.checks[name].failures,[],name+' failed');
  }
}finally{
  socket?.close();chrome.kill();server.kill();await Promise.all([chromeExit,serverExit]);
  await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:250});
}
