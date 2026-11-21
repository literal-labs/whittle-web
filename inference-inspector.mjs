const el=id=>document.getElementById(id);
export function installInspector(){
  const dialog=el('inspector'),slider=el('inspect-position'),play=el('inspect-play');
  let turn=null,selected=null,timer=0,serial=0,queued=0;
  const observations=new WeakMap();
  const paintAvailable=globalThis.PerformanceObserver?.supportedEntryTypes.includes('element');
  if(paintAvailable){
    new PerformanceObserver(list=>{
      for(const e of list.getEntries()){
        const t=observations.get(e.element);
        if(!t||t.paint!=null||document.hidden||!e.intersectionRect?.width||!e.intersectionRect?.height)continue;
        const stamp=e.presentationTime||e.renderTime;
        if(stamp>=t.start){t.paint=stamp-t.start;if(t===turn)refresh();}
      }
    }).observe({type:'element'});
  }
  function stop(){clearInterval(timer);timer=0;play.textContent='Play slowly';}
  function frame(){
    const step=(selected??turn)?.steps[Number(slider.value)];
    const area=el('inspect-frame');area.replaceChildren();if(!step)return;
    const chip=(parent,value,kind)=>{
      const n=document.createElement('span');n.className=kind;
      n.textContent=value.text.replaceAll('Ġ',' ').replaceAll('Ċ','↵');n.title='Token '+value.id+' · '+kind;
      parent.append(n);
    };
    if(step.proposed){
      const row=label=>{const line=document.createElement('div');const title=document.createElement('small');title.textContent=label;line.append(title);area.append(line);return line;};
      const draft=row('Draft'),verified=row('Emitted');
      step.proposed.forEach((p,i)=>{
        const differs=i===step.accepted&&step.delivered[i]&&p.id!==step.delivered[i].id;
        chip(draft,p,i<step.accepted?'accepted':differs?'rejected':'unchecked');
      });
      for(const t of step.delivered)chip(verified,t,'emitted');
      el('inspect-description').textContent='Step '+(Number(slider.value)+1)+' · the target accepted '+step.accepted+' of '+step.proposed.length+' proposed tokens. A crossed-out token differs from the target. Dimmed tokens follow the stopping point.';
    }else{area.textContent=step.text;el('inspect-description').textContent='Text delivered to chat · '+Math.round(step.ms)+' ms after you pressed Send.';}
  }
  function render(){
    queued=0;if(!dialog.open)return;
    const view=selected??turn;
    el('inspect-intro').textContent=view?view.question:'Send a message to inspect its prompt and the words that follow.';
    const list=el('inspect-facts');list.replaceChildren();
    const fact=(title,value)=>{const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=title;dd.textContent=value;list.append(dt,dd);};
    if(view){
      fact('Prompt processing',view.rounds.length?view.rounds.reduce((sum,r)=>sum+r.read,0)+' tokens evaluated in '+Math.round(view.rounds.reduce((sum,r)=>sum+r.ms,0))+' ms':view.prefill||'Waiting for the engine');
      fact('First answer on screen',view.paint!=null?Math.round(view.paint)+' ms · browser paint':view.visibleFrame!=null?Math.round(view.visibleFrame)+' ms · visible frame estimate':view.end?'No visible frame recorded':'Waiting for visible text');
      fact('Draft verification',view.drafted?view.accepted+' of '+view.drafted+' proposed tokens accepted':view.end?'No draft verification in this reply':'Waiting for the decoder');
      if(view.omitted)fact('Earlier context',view.omitted+' earlier messages omitted from this prompt. You can still read them in chat.');
      fact('Reply',view.end||'In progress');
    }
    el('inspect-replay').hidden=!view?.steps.length;
    slider.max=Math.max(0,(view?.steps.length??0)-1);slider.disabled=play.disabled=Number(slider.max)===0;frame();
  }
  function refresh(){if(dialog.open&&!queued)queued=requestAnimationFrame(render);}
  function show(record){
    stop();slider.value=0;selected=record;if(!dialog.open)dialog.showModal();render();
  }
  el('chat-art').onclick=()=>show(null);
  el('inspect-close').onclick=()=>dialog.close();dialog.onclose=()=>{stop();selected=null;};
  slider.oninput=()=>{stop();frame();};
  play.onclick=()=>{
    if(timer){stop();return;}
    if(+slider.value>=+slider.max)slider.value=0;frame();play.textContent='Pause replay';
    timer=setInterval(()=>{if(+slider.value>=+slider.max){stop();return;}slider.value=+slider.value+1;frame();},800);
  };
  return {
    clear(){
      turn=null;selected=null;stop();if(dialog.open)dialog.close();
      for(const id of ['inspect-intro','inspect-facts','inspect-description','inspect-frame'])el(id).replaceChildren();
      refresh();
    },
    start(question,element,start){
      stop();slider.value=0;turn={question,start,id:++serial,steps:[],rounds:[],drafted:0,accepted:0};
      element.setAttribute('elementtiming','whittle-reply-'+turn.id);observations.set(element,turn);refresh();
    },
    context(omitted){if(turn){turn.omitted=omitted;refresh();}},
    prefilled(stats){if(turn){turn.rounds.push(stats);refresh();}},
    progress(label){const m=/^Reading prompt · (\d+) \/ (\d+)/.exec(label);if(!turn||!m)return;turn.prefill='Reading token '+m[1]+' of '+m[2];turn.promptSize=m[2];refresh();},
    piece(element){
      if(!turn||turn.marked&&turn.steps.length>=12)return;
      if(!element.textContent.trim())return;
      if(!turn.marked){turn.marked=true;const block=element.firstElementChild??element;
        block.setAttribute('elementtiming','whittle-reply-'+turn.id);observations.set(block,turn);
        if(turn.promptSize)turn.prefill=turn.promptSize+' tokens in the prompt';
        const current=turn;
        function visibleFrame(){
          if(turn!==current||current.paint!=null||document.hidden||!element.isConnected)return;
          const pane=el('log').getBoundingClientRect();
          const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT);
          for(let n=0;n<12&&walker.nextNode();n++){
            const node=walker.currentNode,word=/\S+/.exec(node.textContent);if(!word)continue;
            const range=document.createRange();range.setStart(node,word.index);range.setEnd(node,word.index+word[0].length);
            const r=range.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
            if(r.width&&r.height&&x>0&&x<innerWidth&&y>Math.max(0,pane.top)&&y<Math.min(innerHeight,pane.bottom)&&element.contains(document.elementFromPoint(x,y))){
              current.visibleFrame=performance.now()-current.start;refresh();return;
            }
          }
          if(!current.end&&performance.now()-current.start<60000)setTimeout(()=>requestAnimationFrame(visibleFrame),160);
        }
        requestAnimationFrame(visibleFrame);
      }
      if(!turn.drafted&&turn.steps.length<12){turn.steps.push({text:element.textContent.slice(-80),ms:performance.now()-turn.start});refresh();}
    },
    decoder(data){if(!turn)return;turn.drafted=data.drafted;turn.accepted=data.accepted;if(data.steps.length)turn.steps=data.steps;refresh();},
    replyButton(){
      const record=turn,button=document.createElement('button');button.type='button';button.className='inspect-reply';
      button.textContent='Inspect reply';button.setAttribute('aria-haspopup','dialog');button.onclick=()=>show(record);return button;
    },
    finish(data){if(turn){turn.end=data.reason||data.text||'Complete';if(turn.marked&&turn.promptSize)turn.prefill=turn.promptSize+' tokens in the final prompt';refresh();}}
  };
}
