// Only normalized text crosses into the inference worker. Preserve the user-facing
// filename so citations, preview and additional searches all refer to the same file.
const textLimit=4*1024*1024,containerLimit=16*1024*1024;
const decoder=new TextDecoder('utf-8',{fatal:true});

async function officeText(bytes,kind,signal){
  const {Unzip,UnzipInflate}=await import('../../assets/fflate.mjs');
  const target=kind==='docx'?'word/document.xml':'content.xml';
  let length=0,complete=false,found=false;
  const chunks=[];
  const unzip=new Unzip(entry=>{
    if(entry.name!==target)return;
    if(found)throw Error('This document contains duplicate main text entries.');
    found=true;
    entry.ondata=(error,data,final)=>{
      if(error)throw error;
      length+=data.length;
      if(length>12*1024*1024)throw Error('The expanded document is too large.');
      chunks.push(data);complete=final;
    };
    entry.start();
  });
  unzip.register(UnzipInflate);
  for(let start=0;start<bytes.length;start+=16384){
    if(start&&start%(512*1024)===0)await new Promise(resolve=>setTimeout(resolve,0));
    signal?.throwIfAborted();
    unzip.push(bytes.subarray(start,start+16384),start+16384>=bytes.length);
  }
  if(!complete)throw Error('The document is damaged, encrypted or missing its main text.');
  const xml=decoder.decode(await new Blob(chunks).arrayBuffer());
  if(/<!DOCTYPE/i.test(xml))throw Error('Document type declarations are unsupported.');
  const dom=new DOMParser().parseFromString(xml,'application/xml');
  if(dom.getElementsByTagName('parsererror').length)throw Error('The document XML could not be read.');
  const word='http://schemas.openxmlformats.org/wordprocessingml/2006/main',odt='urn:oasis:names:tc:opendocument:xmlns:text:1.0';
  const strict='http://purl.oclc.org/ooxml/wordprocessingml/main';
  const paragraphs=[],visited=new WeakSet();
  const isWord=kind==='docx';
  const para=p=>isWord?[word,strict].includes(p.namespaceURI)&&p.localName==='p':p.namespaceURI===odt&&['p','h'].includes(p.localName);
  function paragraphText(p){
    const parts=[];
    if(isWord){
      for(const tag of p.getElementsByTagNameNS(p.namespaceURI,'*')){
        if(tag.localName==='t')parts.push(tag.textContent);
        if(tag.localName==='tab')parts.push('\t');
        if(tag.localName==='br')parts.push('\n');
      }
      const style=p.getElementsByTagNameNS(p.namespaceURI,'pStyle')[0]?.getAttributeNS(p.namespaceURI,'val')??'';
      const level=/^heading\s*([1-6])/i.exec(style);
      const bullet=p.getElementsByTagNameNS(p.namespaceURI,'numPr').length>0;
      return (level?'#'.repeat(Number(level[1]))+' ':bullet?'• ':'')+parts.join('');
    }
    const walker=dom.createTreeWalker(p,NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT);
    while(walker.nextNode()){
      const n=walker.currentNode;
      if(n.nodeType===3)parts.push(n.data);
      else if(n.namespaceURI===odt&&n.localName==='s')parts.push(' '.repeat(Math.max(1,Math.min(100,Number(n.getAttributeNS(odt,'c'))||1))));
      else if(n.namespaceURI===odt&&['tab','line-break'].includes(n.localName))parts.push(n.localName==='tab'?'\t':'\n');
    }
    const level=Math.max(1,Math.min(6,Number(p.getAttributeNS(odt,'outline-level'))||1));
    return (p.localName==='h'?'#'.repeat(level)+' ':'')+parts.join('');
  }
  for(const node of dom.getElementsByTagNameNS('*','*')){
    if(visited.has(node))continue;
    if(para(node)){paragraphs.push(paragraphText(node));continue;}
    const tableName=isWord?'tbl':'table';
    if(node.localName!==tableName)continue;
    const rows=[];
    for(const row of node.getElementsByTagNameNS('*',isWord?'tr':'table-row')){
      // Nested tables live in their parent cell.
      let parent=row.parentElement;while(parent&&parent.localName!==tableName)parent=parent.parentElement;
      if(parent!==node)continue;
      const cells=[];
      for(const cell of row.children){
        if(!(isWord?cell.localName==='tc':['table-cell','covered-table-cell'].includes(cell.localName)))continue;
        const parts=[];
        for(const p of cell.getElementsByTagNameNS('*','*')){
          visited.add(p);if(para(p))parts.push(paragraphText(p));
        }
        const value=parts.join(' ').replace(/\s+/g,' ').trim().replaceAll('\\','\\\\').replaceAll('|','\\|');
        const repeat=isWord?1:Math.max(1,Math.min(256,Number(cell.getAttributeNS(node.namespaceURI,'number-columns-repeated'))||1));
        for(let n=0;n<repeat;n++)cells.push(value);
      }
      if(cells.length)rows.push(cells);
    }
    if(rows.length){
      const line=cells=>'| '+cells.join(' | ')+' |';
      paragraphs.push('',line(rows[0]),line(rows[0].map(()=>'---')),...rows.slice(1).map(line),'');
    }
  }
  return paragraphs.join('\n');
}

async function openPdf(bytes){
  const {getDocument,GlobalWorkerOptions}=await import('../../assets/pdf.min.mjs');
  GlobalWorkerOptions.workerSrc=new URL('../../assets/pdf.worker.min.mjs',import.meta.url).href;
  return getDocument({data:bytes,isEvalSupported:false,useWorkerFetch:false,useWasm:false});
}
async function pdfText(bytes,signal){
  const task=await openPdf(bytes);
  const abort=()=>{void task.destroy();};
  signal?.addEventListener('abort',abort,{once:true});
  try{
    signal?.throwIfAborted();const pdf=await task.promise;
    const pages=[];let length=0;
    for(let i=1;i<=pdf.numPages;i++){
      signal?.throwIfAborted();const page=await pdf.getPage(i);
      const {items}=await page.getTextContent();
      const body=items.filter(t=>'str' in t).map(t=>t.str+(t.hasEOL?'\n':' ')).join('').trim();
      page.cleanup();
      if(body){length+=body.length;if(length>textLimit)throw Error('The extracted text exceeds 4 MiB.');pages.push('[Page '+i+']\n'+body);}
    }
    if(!pages.length)throw Error('This PDF has no selectable text. Choose a text-based PDF or an OCR copy.');
    return pages.join('\n\n');
  }finally{signal?.removeEventListener('abort',abort);await task.destroy();}
}

export async function prepareDocument(file,signal){
  signal?.throwIfAborted();
  const ext=file.name.toLowerCase().split('.').at(-1);
  const container=['pdf','docx','odt'].includes(ext);
  if(file.size>(container?containerLimit:textLimit))throw Error(container?'Choose a document up to 16 MiB.':'Choose a text file up to 4 MiB.');
  const bytes=new Uint8Array(await file.arrayBuffer());
  let text;
  signal?.throwIfAborted();
  if(ext==='pdf')text=await pdfText(bytes,signal);
  else if(container)text=await officeText(bytes,ext,signal);
  else{
    try{text=decoder.decode(bytes);}catch{throw Error('Choose a UTF-8 text file, DOCX, ODT or a text-based PDF.');}
    if(text.includes('\0'))throw Error('This file is binary. Choose a supported document.');
    return file;
  }
  if(!text.trim())throw Error('No readable document text was found.');
  const result=new File([text],file.name,{type:'text/plain',lastModified:file.lastModified});
  if(result.size>textLimit)throw Error('The extracted text exceeds 4 MiB. Choose a shorter document.');
  return result;
}

export async function drawPdfPage(file,number,selected,canvas,signal){
  const bytes=new Uint8Array(await file.arrayBuffer());signal.throwIfAborted();
  const task=await openPdf(bytes);
  const abort=()=>{void task.destroy();};
  signal.addEventListener('abort',abort,{once:true});
  try{
    signal.throwIfAborted();
    const pdf=await task.promise,page=await pdf.getPage(number),base=page.getViewport({scale:1});
    const scale=Math.min(2,1200/base.width,1600/base.height),view=page.getViewport({scale});
    canvas.width=Math.ceil(view.width);canvas.height=Math.ceil(view.height);
    const ctx=canvas.getContext('2d');await page.render({canvasContext:ctx,canvas,viewport:view}).promise;
    if(selected){
      const normalize=s=>s.replace(/\s+/g,' ').trim();
      const items=(await page.getTextContent()).items.filter(i=>'str' in i);
      let line=[];
      const paint=()=>{
        if(normalize(line.map(i=>i.str).join(' '))===normalize(selected)){
          ctx.fillStyle='rgba(233,166,52,.34)';
          for(const i of line){
            const [x,y]=view.convertToViewportPoint(i.transform[4],i.transform[5]);
            const [w,h]=view.convertToViewportPoint(i.transform[4]+i.width,i.transform[5]+i.height);
            ctx.fillRect(Math.min(x,w),Math.min(y,h),Math.abs(w-x),Math.abs(h-y));
          }
        }
        line=[];
      };
      for(const i of items){line.push(i);if(i.hasEOL)paint();}if(line.length)paint();
    }
    return pdf.numPages;
  }finally{signal.removeEventListener('abort',abort);await task.destroy();}
}
