import {installBenchmark} from './bench/panel.mjs';
const el = id => document.getElementById(id);
const file = el('file'), prompt = el('prompt'), status = el('status'), log = el('log');
const submit = el('submit'), reset = el('reset');
let worker, phase = 'empty', history = [], response, count;
const benchmark=installBenchmark({getWorker:()=>worker,lock:busy=>{file.disabled=busy;state(busy?'benchmark':worker?'ready':'empty');}});
window.whittleBenchmark=benchmark;
function state(value) {
  phase = value;
  el('bench-open').disabled=value!=='ready';
  prompt.disabled = value !== 'ready';
  reset.disabled = value !== 'ready' || !history.length;
  submit.disabled = value === 'ready' ? !prompt.value.trim() : value !== 'generating';
  submit.textContent = value === 'generating' || value === 'stopping' ? 'Stop' : 'Send';
}
function clear() {
  history = [];
  log.replaceChildren();
  const empty = document.createElement('div');
  empty.id = 'empty';
  empty.textContent = 'Your conversation will appear here.';
  log.appendChild(empty);
}
function message(role, text) {
  el('empty')?.remove();
  const node = document.createElement('div');
  node.className = 'message';
  const label = document.createElement('strong');
  label.textContent = role;
  const content = document.createTextNode(text);
  node.append(label, content);
  log.appendChild(node);
  log.scrollTop = log.scrollHeight;
  return content;
}
function fatal(text) {
  benchmark.error(text);
  worker?.terminate();
  worker = null;
  file.disabled=false;
  status.textContent = text + ' Choose a checkpoint to retry.';
  state('empty');
}
file.onchange = () => {
  const selected = file.files[0];
  if (!selected) return;
  worker?.terminate();
  clear();
  file.value = '';
  prompt.value = '';
  el('checkpoint').textContent = selected.name;
  el('runtime').textContent='WebGPU + web worker';
  status.textContent = 'Opening checkpoint…';
  state('loading');
  try { worker = new Worker('./worker.mjs', {type:'module'}); }
  catch (e) { fatal(e.message); return; }
  worker.onerror = e => fatal(e.message || 'The inference worker failed.');
  worker.onmessage = ({data}) => {
    if(benchmark.handle(data)) return;
    switch (data.type) {
      case 'ready':
        benchmark.loaded(selected,data);
        el('runtime').textContent=[data.adapter.description||data.adapter.vendor,data.engine].filter(Boolean).join(' · ');
        status.textContent = data.check || 'Ready'; state('ready'); prompt.focus(); break;
      case 'status': status.textContent = data.text; break;
      case 'piece': {
        if(phase==='stopping')break;
        const follow = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
        response.appendData(data.text);
        count = data.count;
        status.textContent = 'Generating · ' + count + ' tokens';
        if (follow) log.scrollTop = log.scrollHeight;
        break;
      }
      case 'done':
      case 'error':
        if (response.length) history.push({role:'assistant',content:response.data});
        else {
          response.parentElement.remove();
          // A failed or cancelled prefill can be edited and sent again.
          prompt.value = history.pop().content;
          log.lastElementChild?.remove();
        }
        status.textContent = phase==='stopping' && data.type==='done'?'Stopped':
          data.text ?? (data.reason + (count ? ' · ' + count + ' tokens · ' + (count/data.seconds).toFixed(1) + ' tok/s' : ''));
        state('ready'); prompt.focus(); break;
      case 'fatal': fatal(data.text); break;
    }
  };
  worker.postMessage({type:'load', file:selected, profile:new URLSearchParams(location.search).has('profile'), engine:new URLSearchParams(location.search).get('engine'), verify:new URLSearchParams(location.search).get('verify')});
};
reset.onclick = () => {
  worker.postMessage({type:'reset'});
  clear();
  prompt.value = '';
  status.textContent = 'Ready';
  state('ready'); prompt.focus();
};
document.querySelector('form').onsubmit = e => {
  e.preventDefault();
  if (phase === 'generating') {
    worker.postMessage({type:'stop',shown:{count,text:response.data}}); state('stopping'); status.textContent = 'Stopping…'; return;
  }
  const text = prompt.value.trim();
  if (phase !== 'ready' || !text) return;
  history.push({role:'user',content:text});
  message('You',text);
  response = message('Whittle','');
  prompt.value = '';
  count = 0;
  state('generating');
  worker.postMessage({type:'generate',messages:history});
};
prompt.oninput = () => state(phase);
prompt.onkeydown = e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault(); document.querySelector('form').requestSubmit();
  }
};
