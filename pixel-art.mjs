import {createRenderer} from './sculpture-renderer.mjs';

const sculptures=new WeakMap();
const normalized=(value,size)=>Math.max(-1,Math.min(1,2*value/Math.max(size,1)-1));

export function createSculpture(canvas){
  if(sculptures.has(canvas))return sculptures.get(canvas);
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const state={compact:false,stage:'idle',progress:0,visible:!document.hidden,still:reduced.matches,aimX:0,aimY:0};
  let paused=false,onScreen=true,worker,renderer,transferred=false;
  function send(method,...args){
    if(worker)worker.postMessage({method,args});
    else renderer[method](...args);
  }
  function visibility(){
    state.visible=onScreen&&!document.hidden;
    state.still=paused||reduced.matches;
    send('motion',state.visible,state.still);
  }
  const observer=new IntersectionObserver(entries=>{
    const current=entries.findLast(entry=>entry.target===canvas);
    if(current){onScreen=current.isIntersecting;visibility();}
  });
  function localRenderer(){
    worker?.terminate();worker=null;
    if(transferred){
      // A transferred canvas cannot be reclaimed, even when a module worker
      // fails to start. Keep its ID, classes and slot for the chat handoff.
      const replacement=canvas.cloneNode(false);
      observer.unobserve(canvas);canvas.replaceWith(replacement);
      canvas=replacement;sculptures.set(canvas,control);observer.observe(canvas);
      transferred=false;
    }
    renderer=createRenderer(canvas,state);canvas.dataset.renderer='main';
  }
  const control={
    change(stage,progress=0){
      canvas.dataset.stage=stage;
      progress=Number(progress)||0;
      if(state.stage===stage&&state.progress===progress)return;
      state.stage=stage;state.progress=progress;send('change',stage,progress);
    },
    burst(n,keyEvent=false){if(!state.still)send('burst',n,keyEvent);},
    pause(value){paused=value;visibility();},
    compact(value){
      if(state.compact===value)return;
      state.compact=value;point(0,0);send('compact',value);
    }
  };
  try{
    if(typeof canvas.transferControlToOffscreen==='function'&&typeof Worker==='function'){
      worker=new Worker(new URL('./sculpture-worker.mjs',import.meta.url),{type:'module',name:'Whittle sculpture'});
      worker.onerror=localRenderer;
      const surface=canvas.transferControlToOffscreen();transferred=true;
      worker.postMessage({canvas:surface,state},[surface]);canvas.dataset.renderer='worker';
    }else localRenderer();
  }catch{localRenderer();}
  function point(x,y){
    if(x===state.aimX&&y===state.aimY)return;
    state.aimX=x;state.aimY=y;send('point',x,y);
  }
  document.addEventListener('pointermove',event=>{
    if(!event.isPrimary||state.still||!state.visible)return;
    if(state.compact||event.pointerType==='touch'){
      if(event.target!==canvas)return;
      const b=canvas.getBoundingClientRect();
      point(normalized(event.clientX-b.left,b.width),normalized(event.clientY-b.top,b.height));
    }else point(normalized(event.clientX,innerWidth),normalized(event.clientY,innerHeight));
  },{passive:true,capture:true});
  document.addEventListener('pointerout',event=>{
    if(!event.relatedTarget||((state.compact||event.pointerType==='touch')&&event.target===canvas))point(0,0);
  },{passive:true,capture:true});
  document.addEventListener('pointerdown',event=>{if(event.target===canvas)send('engage');},{passive:true});
  window.addEventListener('blur',()=>point(0,0));
  document.addEventListener('visibilitychange',visibility);reduced.addEventListener('change',visibility);
  observer.observe(canvas);sculptures.set(canvas,control);return control;
}
