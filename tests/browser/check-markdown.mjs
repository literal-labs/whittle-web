// Browser-only regression for formatting that closes across streamed chunks.
import {createAnswer} from '../../src/chat/markdown-view.mjs';
export async function checkStreamingMarkdown(){
  const host=document.createElement('div'),placeholder=document.createTextNode('');host.append(placeholder);
  const view=createAnswer(placeholder),answer=view.element;
  const nextFrame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
  const assert=(value,message)=>{if(!value)throw Error(message);};
  view.append('## Workshop\n\nA **wood');
  const heading=answer.querySelector('h3'),paragraph=answer.querySelector('p');
  assert(heading?.textContent==='Workshop','Heading should appear before completion');
  view.append(' shaving** curls.\n\n1. First\n2. Second\n\n```js\nconst a =');
  await nextFrame();
  assert(answer.querySelector('strong')?.textContent==='wood shaving','Split emphasis delimiter');
  assert(answer.querySelectorAll('ol li').length===2,'Streaming list');
  const code=answer.querySelector('pre code');
  assert(code?.textContent==='const a =','Unclosed code fence should render immediately');
  view.append(' 1;\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n![Private](https://invalid.example/image)\n\n<img src=https://invalid.example/raw>\n\n[unsafe](javascript:alert(1))');
  await nextFrame();
  assert(answer.querySelector('h3')===heading&&answer.querySelector('p')===paragraph&&answer.querySelector('pre code')===code,'Stable blocks must retain their DOM nodes');
  assert(code.textContent==='const a = 1;'&&answer.querySelectorAll('table td').length===2,'Closed fence and table');
  assert(!answer.querySelector('img,script,iframe,a[href^="javascript:"]'),'Unsafe markup became active');
  const html=answer.innerHTML;view.flush();assert(answer.innerHTML===html,'Completion changed fully rendered markup');
  return 'Headings, split emphasis, lists, open and closed fences, tables, stable nodes and inert images passed.';
}
