// The fixed sampler cases native-sampler.mjs records and check-sampler.mjs replays: logits
// and seen sets are generated from seeds, so the fixture stores only the results.
import {cardDirect,cardThinking,answer,seededRandom} from '../src/chat/chat-settings.mjs';

const VOCAB=248320;

function logits(n,seed,{scale=3,ties=false,peak=false}={}){
  const random=seededRandom(seed),out=new Float32Array(n);
  for(let i=0;i<n;i++){
    // A normal sample (Box-Muller), so a few tokens stand out from a long tail.
    const u=Math.max(random(),1e-12),v=random();
    out[i]=scale*Math.sqrt(-2*Math.log(u))*Math.cos(2*Math.PI*v);
  }
  if(ties)for(let i=0;i<n;i+=3)out[i]=out[i-(i%9)];
  if(peak)out[Math.floor(n/2)]=40;
  return out;
}
function seenIds(n,count,seed){
  const random=seededRandom(seed),ids=new Set();
  while(ids.size<count)ids.add(Math.floor(random()*n));
  return [...ids];
}
function topIds(scores,count){
  return [...scores.keys()].sort((a,b)=>scores[b]-scores[a]||a-b).slice(0,count);
}

export function samplerCases(){
  const full=logits(VOCAB,11),small=logits(64,12,{scale:1,ties:true}),mid=logits(10000,13,{scale:2});
  return [
    {name:'card, thinking on, full vocabulary',scores:full,settings:cardThinking,seen:seenIds(VOCAB,50,21),seed:1,draws:200},
    {name:'card, thinking off, the top tokens seen',scores:full,settings:cardDirect,seen:topIds(full,6),seed:2,draws:200},
    {name:'balanced answer (min_p)',scores:full,settings:answer,seen:topIds(full,3),seed:3,draws:200},
    {name:'ties',scores:small,settings:{...cardThinking,top_k:20},seen:[0,9,18],seed:4,draws:200},
    {name:'repetition penalty on negative logits',scores:mid,settings:{...cardDirect,repetition_penalty:1.3},seen:[...topIds(mid,4),...seenIds(10000,40,22)],seed:5,draws:200},
    {name:'top_k off, top_p 0.9',scores:mid,settings:{...cardThinking,top_k:0,top_p:0.9},seen:[],seed:6,draws:200},
    {name:'peaked',scores:logits(10000,14,{peak:true}),settings:cardThinking,seen:[],seed:7,draws:20},
    {name:'greedy',scores:mid,settings:{...cardThinking,temperature:0},seen:[],seed:8,draws:5}
  ];
}
