// Chat defaults adapted from whittle-engine/tg_server.c. Dates resolve on device.
export const thinking = {
  "temperature": 1.0,
  "top_p": 0.95,
  "top_k": 20,
  "min_p": 0.0,
  "presence_penalty": 1.5,
  "repetition_penalty": 1.0
};
export const answer = {
  "temperature": 0.3,
  "top_p": 0.8,
  "top_k": 20,
  "min_p": 0.05,
  "presence_penalty": 0.5,
  "repetition_penalty": 1.0
};
export const systemPrompt = "You are Whittle 9B, a small assistant from Literal Labs running locally in this browser (a ternary-compressed Qwen3.5-9B).\n\nPick the most likely meaning of the question and one approach, and commit to it. Lead with the answer, at the length the request implies: a quick factual question gets a sentence or two; \"tell me about\" or \"explain\" gets a few short, organised paragraphs. Give one solution, not a menu of alternatives, unless asked. If a request is genuinely ambiguous, answer the likeliest reading and state your assumption in one line.\n\nAccuracy matters more than completeness. Your memory of specific numbers, dates, names and places is unreliable: only state ones you are confident of, and otherwise say you are not sure.\n\nFiction, poems and history about hard subjects are fine; decline only real instructions for causing harm, briefly and without a lecture.\n\nYour reply is the final, clean answer, with no drafts and no visible self-corrections or comments about the answer itself.\n\n(Reference, for questions about dates or recent events only: today is {date}.)";
export const closeThought = "\n\nConsidering the limited time by the user, I have to give the solution based on the thinking directly now.\n</think>\n\n";
export const closeThoughtWithTools = "\n\nConsidering the limited time by the user, I have to act now: I will call a tool if I still need facts, otherwise I will answer directly.\n</think>\n\n";
// The model card's recommended sampling (as the parent Qwen3.5-9B card gives it): one set
// for a turn with thinking on, applied to the whole turn, another for a turn without.
export const cardThinking = {
  "temperature": 1.0,
  "top_p": 0.95,
  "top_k": 20,
  "min_p": 0.0,
  "presence_penalty": 1.5,
  "repetition_penalty": 1.0
};
export const cardDirect = {
  "temperature": 0.7,
  "top_p": 0.8,
  "top_k": 20,
  "min_p": 0.0,
  "presence_penalty": 1.5,
  "repetition_penalty": 1.0
};
export const presets = {
  "fast": {
    "label": "Fast",
    "reasoning_effort": "auto",
    "greedy": true
  },
  "card": {
    "label": "Model card",
    "reasoning_effort": "auto",
    "wholeTurn": true,
    "exactEvidence": true,
    "thinking": cardThinking,
    "answer": cardDirect
  },
  "balanced": {
    "label": "Balanced",
    "reasoning_effort": "auto"
  },
  "precise": {
    "label": "Precise",
    "reasoning_effort": "medium",
    "answer": {
      "temperature": 0.3,
      "top_p": 0.8
    }
  },
  "creative": {
    "label": "Creative",
    "reasoning_effort": "off",
    "answer": {
      "temperature": 1.0,
      "top_p": 0.95,
      "presence_penalty": 0.5
    }
  },
  "code": {
    "label": "Code",
    "reasoning_effort": "medium",
    "thinking": {
      "temperature": 0.6,
      "presence_penalty": 0.0
    },
    "answer": {
      "temperature": 0.6,
      "top_p": 0.95,
      "presence_penalty": 0.0
    }
  }
};

export function presetSettings(name='fast'){
  const native=presets[name]??presets.balanced;
  return {preset:name,systemPrompt,maxTokens:4096,effort:native.reasoning_effort==='medium'?'medium':'low',
    greedy:!!native.greedy,wholeTurn:!!native.wholeTurn,exactEvidence:!!native.exactEvidence,
    thinking:{...thinking,...native.thinking},answer:{...answer,...native.answer}};
}
/**
 * The sampling settings for the next token. With `wholeTurn` (the model card's way) the
 * turn's mode picks one set for every token; otherwise the reasoning phase uses `thinking`
 * and the reply `answer`.
 */
export function phaseSettings(config,{thinkingTurn,inThought}){
  return (config.wholeTurn?thinkingTurn:inThought)?config.thinking:config.answer;
}
/**
 * The system prompt for a turn without tools: nothing can calculate for the model, so a
 * puzzle or a sum is worked out in a line before the result. Leading with the result made
 * the release checkpoint commit to a wrong one and correct itself mid-reply.
 */
export function withoutTools(prompt){
  return prompt.replace('Lead with the answer, at the length the request implies',
    'Lead with the answer (for a puzzle or a calculation, work it out in a line first, then state the result), at the length the request implies');
}
export function promptForToday(template,date=new Date()){
  const day=new Intl.DateTimeFormat('en-GB',{weekday:'long',day:'numeric',month:'long',year:'numeric'}).format(date);
  return template.replaceAll('{date}',()=>day);
}

/**
 * A seeded random source in [0, 1): splitmix64, as whittle-engine's sampler draws, so a
 * seed reproduces a reply, and the same logits and seed draw the same token as the engine.
 * Seed 0 means the engine's default seed.
 */
export function seededRandom(seed){
  let x=BigInt.asUintN(64,BigInt(seed||0x5eed));
  return ()=>{
    x=BigInt.asUintN(64,x+0x9E3779B97F4A7C15n);
    let z=x;
    z=BigInt.asUintN(64,(z^(z>>30n))*0xBF58476D1CE4E5B9n);
    z=BigInt.asUintN(64,(z^(z>>27n))*0x94D049BB133111EBn);
    z^=z>>31n;
    return Number(z>>11n)/9007199254740992;
  };
}
/** A fresh 32-bit seed for one reply. */
export function randomSeed(){return crypto.getRandomValues(new Uint32Array(1))[0]||1;}

const f32=Math.fround;
/**
 * The processed next-token distribution, in whittle-engine's order and float32 rounding:
 * repetition and presence penalties on seen tokens, top-k (ties to the lower id),
 * temperature softmax over the kept tokens, the smallest top-p prefix, the min-p floor,
 * renormalised. Temperature 0 is a point mass on the most likely token.
 * Returns { ids, p } sorted by probability, most likely first.
 */
export function tokenDistribution(scores,settings,seen){
  const {temperature,top_k,top_p,min_p,presence_penalty,repetition_penalty}=settings;
  if(temperature<=0){
    let best=0;
    for(let id=1;id<scores.length;id++)if(scores[id]>scores[best])best=id;
    return {ids:[best],p:[1]};
  }
  const pp=f32(presence_penalty),rp=f32(repetition_penalty);
  const k=Math.min(top_k>0?top_k:4096,4096,scores.length);
  const values=new Float64Array(k),ids=new Int32Array(k);
  let used=0;
  for(let id=0;id<scores.length;id++){
    let x=f32(scores[id]);
    if(seen.has(id)){
      if(rp!==1)x=f32(x>0?x/rp:x*rp);
      x=f32(x-pp);
    }
    if(used===k && x<=values[k-1])continue;
    let at=used<k?used++:k-1;
    while(at>0 && values[at-1]<x){values[at]=values[at-1];ids[at]=ids[at-1];at--;}
    values[at]=x;ids[at]=id;
  }
  const T=f32(temperature),p=new Array(used);
  let sum=0;
  // Like the engine: each weight is stored as float32, the sum adds the exact ones.
  for(let i=0;i<used;i++){const e=Math.exp(f32(values[i]-values[0])/T);p[i]=f32(e);sum+=e;}
  for(let i=0;i<used;i++)p[i]=f32(p[i]/sum);
  let keep=used;
  if(top_p>0 && top_p<1){
    let c=0;
    for(let i=0;i<used;i++){c+=p[i];if(c>=f32(top_p)){keep=i+1;break;}}
  }
  if(min_p>0){
    const floor=f32(f32(min_p)*p[0]);
    let kk=0;
    while(kk<keep && p[kk]>=floor)kk++;
    keep=kk||1;
  }
  let total=0;
  for(let i=0;i<keep;i++)total+=p[i];
  const out=new Array(keep);
  for(let i=0;i<keep;i++)out[i]=f32(p[i]/total);
  return {ids:[...ids.subarray(0,keep)],p:out};
}
/** Draw a token from tokenDistribution, as the engine draws: no random number for a point mass. */
export function sampleToken(scores,settings,seen,random=Math.random){
  const d=tokenDistribution(scores,settings,seen);
  if(d.ids.length===1)return d.ids[0];
  const u=random();
  let c=0;
  for(let i=0;i<d.ids.length;i++){c+=d.p[i];if(u<c)return d.ids[i];}
  return d.ids.at(-1);
}

