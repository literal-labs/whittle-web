// Keep the real canvas drawing at hero resolution along its entire path. The
// final dock takes ownership after the last frame; no bitmap cross-fade or swap.
let handoff;
export function cancelReveal(){handoff?.abort();}
export function artInFlight(){return document.documentElement.classList.contains('mark-in-flight');}
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
function glide(element,a,b,duration,arc){
  const frames=[];
  for(let i=0;i<=48;i++){
    const t=i/48,u=t*t*t*(t*(t*6-15)+10);
    const scale=Math.exp(Math.log(b.width/a.width)*u);
    const cx=a.x+a.width/2+(b.x+b.width/2-a.x-a.width/2)*u;
    const cy=a.y+a.height/2+(b.y+b.height/2-a.y-a.height/2)*u-arc*Math.sin(Math.PI*u);
    frames.push({offset:t,transform:'translate3d('+(cx-a.x-a.width*scale/2)+'px,'+(cy-a.y-a.height*scale/2)+'px,0) scale('+scale+')'});
  }
  return element.animate(frames,{duration,fill:'both'});
}
export async function revealChat(update,onDock=()=>{}){
  cancelReveal();
  if(document.hidden || document.documentElement.classList.contains('motion-paused') || matchMedia('(prefers-reduced-motion: reduce)').matches || !Element.prototype.animate){
    update();onDock();return;
  }
  const root=document.documentElement,art=document.getElementById('sculpture'),welcome=document.getElementById('welcome'),title=document.getElementById('welcome-title');
  const controller=new AbortController();handoff=controller;
  const movers=[],effects=[];
  let dock,overlay,changed=false;
  const finishMotion=()=>effects.forEach(effect=>effect.finish());
  try{
    root.classList.add('handoff-prepare');
    await delay(530);
    if(controller.signal.aborted)return;
    const from=art.getBoundingClientRect(),fromTitle=title.getBoundingClientRect();
    const size=getComputedStyle(title).fontSize;
    const ink=title.cloneNode(true);ink.removeAttribute('id');ink.setAttribute('aria-hidden','true');
    // Measure the text itself. The heading element occupies the full grid column.
    const range=document.createRange();range.selectNodeContents(title);
    const titleWidth=range.getBoundingClientRect().width;
    root.classList.add('mark-in-flight');
    update();changed=welcome.hidden;
    if(!changed)return;
    dock=art.parentNode;
    const to=art.getBoundingClientRect(),small=document.querySelector('.chat-title');
    const smallRange=document.createRange();smallRange.selectNodeContents(small);
    const toTitle=small.getBoundingClientRect(),toWidth=smallRange.getBoundingClientRect().width;
    root.classList.add('chat-arriving');
    overlay=document.createElement('div');overlay.className='handoff-overlay';overlay.setAttribute('aria-hidden','true');document.body.append(overlay);
    function float(node,rect){
      const wrap=document.createElement('div');wrap.className='handoff-mover';
      Object.assign(wrap.style,{left:rect.x+'px',top:rect.y+'px',width:rect.width+'px',height:rect.height+'px'});
      wrap.append(node);overlay.append(wrap);movers.push(wrap);return wrap;
    }
    if(from.width>0&&to.width>0){
      effects.push(glide(float(art,from),from,to,1250,clamp(Math.abs(to.x-from.x)*.075,8,50)));
    }
    if(titleWidth>0&&toWidth>0){
      const start={x:fromTitle.x,y:fromTitle.y,width:titleWidth,height:fromTitle.height};
      const end={x:toTitle.x,y:toTitle.y,width:toWidth,height:toTitle.height};
      ink.style.fontSize=size;ink.style.margin='0';ink.style.whiteSpace='nowrap';
      effects.push(glide(float(ink,start),start,end,970,8));
    }
    controller.signal.addEventListener('abort',finishMotion,{once:true});
    window.addEventListener('resize',finishMotion,{once:true});
    await Promise.all(effects.map(effect=>effect.finished.catch(()=>{})));
  }finally{
    window.removeEventListener('resize',finishMotion);
    if(dock && overlay?.contains(art))dock.append(art);
    overlay?.remove();
    effects.forEach(effect=>effect.cancel());
    root.classList.remove('handoff-prepare','mark-in-flight','chat-arriving');if(changed)onDock();
    if(handoff===controller)handoff=null;
  }
}
export function transferPosition(label,fraction,downloaded,previous){
  if(label.startsWith('Downloading'))return Math.max(previous,.72*(fraction??0));
  if(label.startsWith('Verifying'))return Math.max(previous,.72+.16*(fraction??0));
  const offset=downloaded ? 0.88 : 0;
  const layers=/Loading layer (\d+) of (\d+)/i.exec(label);
  if(layers)return Math.max(previous,offset+(.97-offset)*Number(layers[1])/Number(layers[2]));
  const check=/Checking GPU output · (\d+) \/ (\d+)/.exec(label);
  if(check)return Math.max(previous,.97+.025*Number(check[1])/Number(check[2]));
  return Math.max(previous,offset);
}

export {formatAnswer} from '../chat/markdown-view.mjs';
