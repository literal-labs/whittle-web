// This function runs inside the foreground demo tab. The runner uses the same
// form, Stop button, status messages and rendered transcript as a person.
export async function checkChat(checkpointProof,observePaint=false) {
  const q=s=>document.querySelector(s), form=q('form'),input=q('#prompt'),status=q('#status');
  const assert=(condition,message)=>{if(!condition)throw Error(message);};
  const testStatus=(element,predicate)=>new Promise(resolve=>{
    const observe=new MutationObserver(()=>{if(predicate(element.textContent)){observe.disconnect();resolve();}});
    observe.observe(element,{childList:true,subtree:true,characterData:true});
    if(predicate(element.textContent)){observe.disconnect();resolve();}
  });
  const reset=()=>{if(!q('#reset').disabled)q('#reset').click();};
  async function turn(prompt,{stopAfter,stopPrefill=false}={}){
    const pieces=[],promptSteps=[];
    let firstFrame=null,firstVisible=false,stopSent=false,tabWasHidden=document.hidden;
    if(observePaint && stopAfter===16)q('#conversation').scrollIntoView({block:'start',behavior:'instant'});
    const start=performance.now();
    let firstTextPaintMs=null,firstTextPaintSource=null,paintRect=null,marked;
    const recordPaint=entries=>{
      for(const entry of entries){
        if(entry.element!==marked || entry.identifier!=='first-answer-text' || !entry.intersectionRect.width || !entry.intersectionRect.height)continue;
        const t=entry.presentationTime || entry.renderTime;
        if(firstTextPaintMs===null && t>=start){
          firstTextPaintMs=t-start;
          firstTextPaintSource=entry.presentationTime?'presentationTime':'renderTime';
          paintRect=entry.intersectionRect.toJSON();
        }
      }
    };
    let paints;
    if(observePaint && stopAfter===16 && PerformanceObserver.supportedEntryTypes.includes('element')){
      paints=new PerformanceObserver(list=>recordPaint(list.getEntries()));
      paints.observe({type:'element'});
    }
    return new Promise((resolve,reject)=>{
      const observer=new MutationObserver(async()=>{
        tabWasHidden||=document.hidden;
        const s=status.textContent,t=performance.now()-start;
        const pre=s.match(/^Reading prompt · (\d+) \/ (\d+)/);
        if(pre){promptSteps.push({index:+pre[1],total:+pre[2],ms:t});if(stopPrefill&&!stopSent){stopSent=true;form.requestSubmit();}}
        const gen=s.match(/^Generating · (\d+)/);
        if(gen){
          const n=Number(gen[1]);
          if(pieces.at(-1)?.n!==n)pieces.push({n,ms:t});
          const content=q('#log .message:last-child[data-role=assistant] .answer');
          if(!firstVisible && content?.textContent){
            firstVisible=true;requestAnimationFrame(()=>{firstFrame=performance.now()-start;});
          }
          if(stopAfter && n>=stopAfter && !stopSent){stopSent=true;form.requestSubmit();}
        }
        if(!input.disabled || s.includes('retry')){
          observer.disconnect();
          if(paints){
            if(firstTextPaintMs===null)await new Promise(done=>setTimeout(done,150));
            recordPaint(paints.takeRecords());paints.disconnect();
          }
          if(s.includes('retry')){reject(Error(s));return;}
          resolve({status:s,pieces,promptSteps,firstFrameMs:tabWasHidden?null:firstFrame,
            ...(observePaint?{firstTextPaintMs:tabWasHidden?null:firstTextPaintMs,firstTextPaintSource,paintRect,browserAnimationFrameMs:firstFrame}:{}),tabWasHidden,completionMs:t,
            reply:q('#log .message:last-child[data-role=assistant] .answer')?.textContent??''});
        }
      });
      observer.observe(status,{childList:true,subtree:true,characterData:true});
      input.value=prompt;input.dispatchEvent(new Event('input'));form.requestSubmit();
      if(paints){
        // A distinct block gives the answer its own text paint, separate from
        // the role label. The live Text node still receives every worker update.
        const content=q('#log .message:last-child[data-role=assistant] .answer');
        marked=document.createElement('div');marked.setAttribute('elementtiming','first-answer-text');
        content.before(marked);marked.append(content);
      }
    });
  }
  assert(!q('#conversation').hidden && q('#benchmark').hidden,'Chat must open by default');
  const counting='Count from one to twenty in words, separated by commas.';
  const runs=[];
  for(let round=0;round<4;round++){
    reset();
    const r=await turn(counting,{stopAfter:16});
    assert(r.status==='Stopped' && r.pieces.at(-1)?.n===16,
      'Streaming or Stop failed, status '+r.status+', last token '+r.pieces.at(-1)?.n);
    runs.push({round,warmup:round===0,...r});
  }
  reset();
  assert(q('#empty') && !input.value,'New chat did not clear the transcript');
  const first=await turn('Explain what a hash map is in two sentences.');
  assert(first.status.startsWith('Complete'),'Expected a natural EOS on the short native case');
  const transcript=q('#log').textContent;
  q('#bench-open').click();
  const run=window.whittleBenchmark.start({suite:'ttft4096',mode:'single',checkpointProof}).then(()=>false,()=>true);
  await testStatus(q('#bench-status'),s=>s.includes('prefill'));
  q('#bench-stop').click();
  assert(await run,'Benchmark cancellation did not settle');
  q('#bench-back').click();
  assert(q('#log').textContent===transcript,'Benchmark overwrote the chat transcript');
  const follow=await turn('What is a collision?',{stopAfter:2});
  assert(follow.promptSteps[0]?.index>1,'Chat lost its evaluated prefix across benchmark mode');
  reset();
  const long='A long prefill to cancel. '.repeat(64).trim();
  const cancel=await turn(long,{stopPrefill:true});
  assert(cancel.status==='Stopped' && input.value===long && !q('#log .message'),'Cancelled input was not restored');
  const recover=await turn('Count to five.',{stopAfter:2});
  assert(recover.pieces.length>=2,'Chat did not recover after cancelling prefill');
  reset();
  return {runs,shortEos:first.status,followUpFirstUncached:follow.promptSteps[0],
    benchmarkCancelPreservedChat:true,prefillCancelRestoredInput:true,postCancelTokens:recover.pieces.length,samples:[]};
}
