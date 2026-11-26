import {SuffixDraft} from '../../kernels/lookahead.mjs';
// Both interactive generation and the benchmark evaluate this same decoder.
export function greedy(scores) {
  if (typeof scores==='number') return scores;
  let best = -1, score = -Infinity;
  for (let i = 0; i < scores.length; i++) {
    if (scores[i] > score) { score = scores[i]; best = i; }
  }
  if (best < 0) throw Error('The model produced invalid logits.');
  return best;
}

export async function prefill(session, ids, from, observe) {
  let logits;
  if(session.evalBlock){
    const width=session.prefillWidth??session.model.batched.maxBatch;
    for(let i=from;i<ids.length;i+=width){
      observe.before(i,ids.length);
      const block=ids.slice(i,i+width);
      logits=await session.evalBlock(block,i+block.length===ids.length);
      for(const id of block)observe.evaluated(id);
    }
    return greedy(logits);
  }
  for (let i = from; i < ids.length; i++) {
    observe.before(i, ids.length);
    logits = await session.eval(ids[i], i + 1 === ids.length);
    observe.evaluated(ids[i]);
  }
  return greedy(logits);
}

export async function generateTokens(session, ids, from, limit, observe) {
  const times = [], tokens = [];
  const start = performance.now();
  let id = await prefill(session, ids, from, observe);
  const first = performance.now();
  observe.prefilled?.({total:ids.length,read:ids.length-from,ms:first-start});
  let reason='limit';
  const predictor=session.verify?new SuffixDraft(ids):null;
  session.draft?.begin();
  const speculation={verifySteps:0,drafted:0,accepted:0,committedInputs:0,verifyMs:0,draftMs:0,suffixSteps:0,neuralSteps:0,wideSteps:0,replayMs:0,byWidth:{}};
  let recentAcceptance=.72;
  function deliver(next){
    tokens.push(next);times.push(performance.now()-start);
    const eos=session.model.config.eos_ids.includes(next);
    if(eos)reason='eos';
    observe.token(next,tokens.length,eos);predictor?.add(next);
  }
  observe.check();deliver(id);
  // observe.stop: the caller has seen enough (every verified token is still delivered).
  while(tokens.length<limit && reason!=='eos' && !observe.stop?.()){
    observe.check();
    let draft=null,learned=false,draftMs=0;
    const room=Math.min(session.capacity-session.pos,limit-tokens.length);
    if(predictor && room>=2){
      const proposed=performance.now();
      const wide=session.wideVerify && room>=16?predictor.next(15,10):null;
      const suffix=wide || predictor.next(room>=4?3:1,session.draft?7:3);
      // Shorter blocks avoid two unused target rows when the learned proposal
      // often disagrees. Periodically try the longer chain as the text changes.
      const narrow=room<4 || (recentAcceptance<.51 && speculation.neuralSteps%8!==0);
      const length=session.draft?.adaptive?Math.min(3,room-1):(narrow?1:3);
      draft=wide || (session.draft?await session.draft.next(id,suffix?.length??length,suffix):suffix);
      if(wide)speculation.wideSteps++;
      if(suffix)speculation.suffixSteps++;
      else if(draft){speculation.neuralSteps++;learned=true;}
      draftMs=performance.now()-proposed;speculation.draftMs+=draftMs;
      observe.check();
    }
    if(!draft){
      const logits=await session.eval(id);observe.evaluated(id);
      observe.check();id=greedy(logits);deliver(id);continue;
    }
    const inputs=[id,...draft],stamp=performance.now();
    const target=await session.verify(inputs);
    try{observe.check();}catch(error){
      await session.commitVerified(1);observe.evaluated(id);throw error;
    }
    const verifyMs=performance.now()-stamp;speculation.verifyMs+=verifyMs;
    speculation.verifySteps++;speculation.drafted+=draft.length;
    let keep=0,accepted=0;
    for(let i=0;i<inputs.length;i++){
      keep++;
      const matches=i<draft.length && target[i]===draft[i];
      if(matches){speculation.accepted++;accepted++;}
      if(!matches || session.model.config.eos_ids.includes(target[i]) || tokens.length+keep===limit)break;
    }
    observe.verified?.(draft,accepted,target,keep);
    const restoring=performance.now();
    await session.commitVerified(keep);
    speculation.replayMs+=performance.now()-restoring;
    const bucket=speculation.byWidth[inputs.length]??={steps:0,accepted:0,delivered:0,draftMs:0,verifyMs:0};
    bucket.steps++;bucket.accepted+=accepted;bucket.delivered+=keep;bucket.draftMs+=draftMs;bucket.verifyMs+=verifyMs;
    if(learned && session.draft.adaptive)session.draft.feedback(accepted,keep);
    if(learned)recentAcceptance=.85*recentAcceptance+.15*accepted/draft.length;
    session.draft?.commit(keep,target);
    speculation.committedInputs+=keep;
    for(let i=0;i<keep;i++){observe.evaluated(inputs[i]);id=target[i];deliver(id);}
  }
  const end = performance.now();
  return {tokens, times, reason, promptTokens:ids.length, evaluatedPromptTokens:ids.length-from,
    prefillMs:first-start, ttftMs:times[0], decodeMs:end-first, engineMs:end-start,
    ...(predictor?{speculation}: {})};
}
