import assert from 'node:assert/strict';
import {generateTokens} from '../src/runtime/inference.mjs';

// The tail repeats a 10-token prefix, so the real suffix predictor can take
// both the four- and 16-position paths. Change the oracle at every position.
const prompt=[...Array.from({length:39},(_,i)=>i),...Array.from({length:11},(_,i)=>i)];
function session({wide,depth,change,eos,verify,learned},limit){
  const s={pos:0,capacity:prompt.length+limit+depth,history:[],model:{config:{eos_ids:[eos]}}};
  const next=(x,p)=>p===prompt.length+change?700:x+1;
  s.eval=async id=>{s.history.push(id);return next(id,s.pos++);};
  if(verify){
    let start;
    s.verify=async ids=>{start=s.pos;const result=[];for(const id of ids)result.push(await s.eval(id));return result;};
    s.wideVerify=wide;
    s.commitVerified=async n=>{s.pos=start+n;s.history.length=s.pos;};
    if(learned)s.draft={adaptive:learned==='adaptive',begin(){},commit(){},
      feedback(accepted,checked){assert(accepted<=checked);},
      next:async(first,n,suffix)=>suffix??Array.from(
        {length:learned==='adaptive'?Math.min(n,1+(s.pos%3)):n},(_,i)=>s.pos%5?first+i+1:501+i)};
  }
  return s;
}
const observer={before(){},check(){},evaluated(){},token(){}};
let cases=0,wideGroups=0,threeRows=0;
for(const learned of [false,true,'adaptive'])for(const wide of [false,true])for(const change of [0,1,2,3,7,11,14,15,16,400])
  for(const eos of [13,26,700,-1])for(const limit of [4,15,16,17,36]){
    const params={wide,change,eos,depth:0,learned};
    const a=session({...params,verify:false},limit),b=session({...params,verify:true},limit);
    const ref=await generateTokens(a,prompt,0,limit,observer);
    const candidate=await generateTokens(b,prompt,0,limit,observer);
    assert.deepEqual(candidate.tokens,ref.tokens);assert.equal(candidate.reason,ref.reason);
    assert.deepEqual(b.history,a.history);
    wideGroups+=candidate.speculation.wideSteps;threeRows+=candidate.speculation.byWidth[3]?.steps??0;cases++;
  }
assert(wideGroups>0 && threeRows>0);
console.log(cases+' matched continuations, EOS/limit and committed state; '+wideGroups+' wide and '+threeRows+' three-row verifications');
