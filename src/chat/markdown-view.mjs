// Lex locally and build an allowlisted DOM. Model HTML is always literal text.
// Images retain their descriptions without loading any remote resource.
import {lexer} from '../../assets/marked.mjs';
const tag=name=>document.createElement(name);
function content(tokens){
  const fragment=document.createDocumentFragment();
  for(const token of tokens??[]){
    const node=render(token);if(node)fragment.append(node);
  }
  return fragment;
}
function render(t){
  const wrap=name=>{const node=tag(name);node.append(content(t.tokens));return node;};
  switch(t.type){
    case 'paragraph':return wrap('p');
    case 'heading':return wrap('h'+Math.min(6,t.depth+1));
    case 'strong':return wrap('strong');
    case 'em':return wrap('em');
    case 'del':return wrap('del');
    case 'blockquote':return wrap('blockquote');
    case 'br':return tag('br');
    case 'hr':return tag('hr');
    case 'space':case 'def':return null;
    case 'code':case 'codespan':{
      const code=tag('code');code.textContent=t.text;
      if(t.type==='codespan')return code;
      const pre=tag('pre');pre.append(code);return pre;
    }
    case 'list':{
      const list=tag(t.ordered?'ol':'ul');
      if(t.ordered&&t.start!==1)list.start=t.start;
      for(const item of t.items){const li=tag('li');li.append(content(item.tokens));list.append(li);}
      return list;
    }
    case 'checkbox':return t.checked?'☑ ':'☐ ';
    case 'link':{
      let url;try{url=new URL(t.href);}catch{return content(t.tokens);}
      if(!['https:','http:','mailto:'].includes(url.protocol))return content(t.tokens);
      const a=wrap('a');a.href=url.href;a.rel='noreferrer noopener';a.target='_blank';return a;
    }
    case 'image':return t.text||'[image]';
    case 'table':{
      const scroll=tag('div'),table=tag('table'),head=tag('thead'),body=tag('tbody');
      scroll.className='markdown-table';scroll.append(table);table.append(head,body);
      for(const [i,row] of [t.header,...t.rows].entries()){
        const tr=tag('tr');(i?body:head).append(tr);
        for(const cell of row){const td=tag(i?'td':'th');td.append(content(cell.tokens));tr.append(td);}
      }
      return scroll;
    }
    default:return t.tokens?content(t.tokens):document.createTextNode(t.text??t.raw??'');
  }
}
function patch(parent,next){
  const incoming=[...next.childNodes];
  for(let i=0;i<incoming.length;i++){
    const old=parent.childNodes[i],node=incoming[i];
    if(!old){parent.append(node);continue;}
    if(old.nodeName!==node.nodeName){old.replaceWith(node);continue;}
    if(node.nodeType===Node.TEXT_NODE){
      if(node.data.startsWith(old.data)){if(node.length>old.length)old.appendData(node.data.slice(old.length));}
      else if(old.data!==node.data)old.data=node.data;
    }else{
      for(const name of old.getAttributeNames())if(!node.hasAttribute(name))old.removeAttribute(name);
      for(const {name,value} of node.attributes)if(old.getAttribute(name)!==value)old.setAttribute(name,value);
      if(node.tagName==='BUTTON')old.onclick=node.onclick;
      patch(old,node);
    }
  }
  while(parent.childNodes.length>incoming.length)parent.lastChild.remove();
}
export function createAnswer(placeholder,scrollPane,decorate){
  const element=tag('div');element.className='answer';placeholder.replaceWith(element);
  let raw='',frame=0,previous=[],lastLinks='';
  function flush(){
    if(frame)cancelAnimationFrame(frame);frame=0;
    const follow=scrollPane&&scrollPane.scrollHeight-scrollPane.scrollTop-scrollPane.clientHeight<80;
    const tokens=lexer(raw,{gfm:true}),blocks=tokens.filter(t=>t.type!=='space'&&t.type!=='def');
    const links=JSON.stringify(tokens.links);
    for(const [i,token] of blocks.entries()){
      if(previous[i]===token.raw&&links===lastLinks)continue;
      const next=render(token),old=element.children[i];
      // Each top-level Markdown block occupies one root, including literal HTML.
      const block=next instanceof HTMLElement?next:tag('p');
      if(block!==next)block.append(next??'');
      decorate?.(block);
      if(!old)element.append(block);
      else if(old.tagName!==block.tagName)old.replaceWith(block);
      else{
        if(block.tagName==='OL')old.start=block.start;
        patch(old,block);
      }
    }
    while(element.children.length>blocks.length)element.lastChild.remove();
    previous=blocks.map(t=>t.raw);lastLinks=links;
    if(follow)scrollPane.scrollTop=scrollPane.scrollHeight;
  }
  function update(text){
    if(text===raw)return;
    const first=!raw;raw=text;
    if(first)flush();else if(!frame)frame=requestAnimationFrame(flush);
  }
  return {element,get data(){return raw;},append(text){if(text)update(raw+text);},update,flush};
}
export function formatAnswer(placeholder){
  const raw=placeholder.data,answer=createAnswer(placeholder);answer.append(raw);answer.flush();
}
