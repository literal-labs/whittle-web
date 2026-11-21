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
export const presets = {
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
    thinking:{...thinking,...native.thinking},answer:{...answer,...native.answer}};
}
export function promptForToday(template,date=new Date()){
  const day=new Intl.DateTimeFormat('en-GB',{weekday:'long',day:'numeric',month:'long',year:'numeric'}).format(date);
  return template.replaceAll('{date}',()=>day);
}

// C sampler order: repetition and presence penalties, top-k, temperature,
// nucleus cutoff, relative probability floor, then a normalized weighted draw.
export function sampleToken(scores,settings,seen,random=Math.random){
  const {temperature,top_k,top_p,min_p,presence_penalty,repetition_penalty}=settings;
  if(temperature<=0){
    let best=0;
    for(let id=1;id<scores.length;id++)if(scores[id]>scores[best])best=id;
    return best;
  }
  const k=Math.min(top_k||4096,scores.length);
  const values=new Float64Array(k),ids=new Int32Array(k);
  let used=0;
  for(let id=0;id<scores.length;id++){
    let x=scores[id];
    if(seen.has(id))x=(x>0?x/repetition_penalty:x*repetition_penalty)-presence_penalty;
    if(used===k && x<=values[k-1])continue;
    let at=Math.min(used,k-1);
    while(at>0 && values[at-1]<x){values[at]=values[at-1];ids[at]=ids[at-1];at--;}
    values[at]=x;ids[at]=id;if(used<k)used++;
  }
  const best=values[0];let sum=0;
  for(let i=0;i<used;i++){values[i]=Math.exp((values[i]-best)/temperature);sum+=values[i];}
  let keep=0,mass=0;
  while(keep<used && (keep===0 || (values[keep]>=min_p && (top_p<=0 || mass<top_p*sum))))mass+=values[keep++];
  let draw=random()*mass;
  for(let i=0;i<keep;i++){draw-=values[i];if(draw<0)return ids[i];}
  return ids[keep-1];
}
