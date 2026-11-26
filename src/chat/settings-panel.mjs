import {presetSettings,presets} from './chat-settings.mjs';

const el=id=>document.getElementById(id);
const fields=[
  ['temperature','Temperature',0,2,.01],['top_k','Top k',0,4096,1],
  ['top_p','Top p',0,1,.01],['min_p','Min p',0,1,.01],
  ['presence_penalty','Presence penalty',-2,2,.01],['repetition_penalty','Repetition penalty',.1,3,.01]
];
export function installChatSettings(){
  let active=presetSettings(),draft;
  const dialog=el('settings-dialog'),prefs=el('chat-preset'),panel=el('sampling-fields');
  const table=document.createElement('table');
  const head=table.createTHead().insertRow();
  for(const label of ['Parameter','Thinking','Answer']){
    const th=document.createElement('th');th.scope='col';th.textContent=label;head.append(th);
  }
  const body=table.createTBody();
  for(const [key,label,min,max,step] of fields){
    const row=body.insertRow(),name=document.createElement('th');name.scope='row';name.textContent=label;row.append(name);
    for(const phase of ['thinking','answer']){
      const input=document.createElement('input');
      Object.assign(input,{type:'number',min,max,step,id:phase+'-'+key,required:true});
      input.setAttribute('aria-label',phase+' '+label);
      input.oninput=()=>{if(!fixed(prefs.value)){prefs.value='custom';draft.preset='custom';}};
      row.insertCell().append(input);
    }
  }
  panel.append(table);
  // Fast and Model card show their settings read-only: Fast has none, Model card is the card's.
  const fixed=preset=>preset==='fast'||preset==='card';
  const help={
    fast:'Fast takes the most likely token with the accelerated draft decoder, and ends a reply or a line of reasoning that starts repeating itself. Its answers are repeatable.',
    card:'Model card samples as the model card recommends: the Thinking column for a turn with thinking on, the Answer column for one with it off. Replies that quote files, tools or Wikipedia take the most likely token. Select Balanced to edit the sampling.'
  };
  function render(){
    prefs.value=draft.preset;el('chat-effort').value=draft.effort;el('chat-limit').value=draft.maxTokens;
    el('system-prompt').value=draft.systemPrompt;
    el('style-help').textContent=help[draft.preset]??'The model samples from likely tokens. The Thinking switch in chat controls whether it shows a reasoning phase.';
    for(const [key] of fields)for(const phase of ['thinking','answer']){
      const node=el(phase+'-'+key);node.value=draft[phase][key];node.disabled=fixed(draft.preset);
    }
  }
  el('settings-open').onclick=()=>{draft=structuredClone(active);render();dialog.showModal();};
  prefs.onchange=()=>{
    const prompt=el('system-prompt').value;
    draft=presetSettings(prefs.value);draft.systemPrompt=prompt;render();
  };
  el('settings-defaults').onclick=()=>{draft=presetSettings();render();};
  el('settings-cancel').onclick=()=>dialog.close();
  el('settings-form').onsubmit=e=>{
    e.preventDefault();
    if(!e.target.reportValidity())return;
    draft.systemPrompt=el('system-prompt').value;draft.effort=el('chat-effort').value;
    draft.maxTokens=Number(el('chat-limit').value);
    if(!fixed(draft.preset))for(const [key] of fields)for(const phase of ['thinking','answer'])draft[phase][key]=el(phase+'-'+key).valueAsNumber;
    if(active.preset!==draft.preset && presets[draft.preset]){
      const effort=presets[draft.preset].reasoning_effort;
      if(effort!=='auto')el('thinking').checked=effort!=='off';
    }
    active=draft;dialog.close();
  };
  return ()=>active;
}
