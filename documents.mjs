// Only normalized text crosses into the inference worker. Preserve the user-facing
// filename so citations, preview and additional searches all refer to the same file.
const textLimit=4*1024*1024,containerLimit=16*1024*1024;
const decoder=new TextDecoder('utf-8',{fatal:true});

async function officeText(bytes,kind){
  const {Unzip,UnzipInflate}=await import('./assets/fflate.mjs');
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
  for(let start=0;start<bytes.length;start+=16384)unzip.push(bytes.subarray(start,start+16384),start+16384>=bytes.length);
  if(!complete)throw Error('The document is damaged, encrypted or missing its main text.');
  const xml=decoder.decode(await new Blob(chunks).arrayBuffer());
  if(/<!DOCTYPE/i.test(xml))throw Error('Document type declarations are unsupported.');
  const dom=new DOMParser().parseFromString(xml,'application/xml');
  if(dom.getElementsByTagName('parsererror').length)throw Error('The document XML could not be read.');
  const word='http://schemas.openxmlformats.org/wordprocessingml/2006/main',odt='urn:oasis:names:tc:opendocument:xmlns:text:1.0';
  const strict='http://purl.oclc.org/ooxml/wordprocessingml/main';
  const paragraphs=[];
  for(const p of dom.getElementsByTagNameNS('*','*')){
    if(kind==='docx' && [word,strict].includes(p.namespaceURI) && p.localName==='p'){
      const parts=[];
      for(const tag of p.getElementsByTagNameNS(p.namespaceURI,'*')){
        if(tag.localName==='t')parts.push(tag.textContent);
        if(tag.localName==='tab')parts.push('\t');
        if(tag.localName==='br')parts.push('\n');
      }
      paragraphs.push(parts.join(''));
    }else if(kind==='odt' && p.namespaceURI===odt && ['p','h'].includes(p.localName)){
      const walker=dom.createTreeWalker(p,NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT);
      const parts=[];
      while(walker.nextNode()){
        const n=walker.currentNode;
        if(n.nodeType===3)parts.push(n.data);
        else if(n.namespaceURI===odt && n.localName==='s')parts.push(' '.repeat(Math.max(1,Math.min(100,Number(n.getAttributeNS(odt,'c'))||1))));
        else if(n.namespaceURI===odt && ['tab','line-break'].includes(n.localName))parts.push(n.localName==='tab'?'\t':'\n');
      }
      paragraphs.push(parts.join(''));
    }
  }
  return paragraphs.join('\n');
}

async function pdfText(bytes){
  const {getDocument,GlobalWorkerOptions}=await import('./assets/pdf.min.mjs');
  GlobalWorkerOptions.workerSrc=new URL('./assets/pdf.worker.min.mjs',import.meta.url).href;
  const task=getDocument({data:bytes,isEvalSupported:false,useWorkerFetch:false,useWasm:false,disableFontFace:true});
  try{
    const pdf=await task.promise;
    const pages=[];let length=0;
    for(let i=1;i<=pdf.numPages;i++){
      const page=await pdf.getPage(i);
      const {items}=await page.getTextContent();
      const body=items.filter(t=>'str' in t).map(t=>t.str+(t.hasEOL?'\n':' ')).join('').trim();
      page.cleanup();
      if(body){length+=body.length;if(length>textLimit)throw Error('The extracted text exceeds 4 MiB.');pages.push('[Page '+i+']\n'+body);}
    }
    if(!pages.length)throw Error('This PDF has no selectable text. Choose a text-based PDF or an OCR copy.');
    return pages.join('\n\n');
  }finally{await task.destroy();}
}

export async function prepareDocument(file){
  const ext=file.name.toLowerCase().split('.').at(-1);
  const container=['pdf','docx','odt'].includes(ext);
  if(file.size>(container?containerLimit:textLimit))throw Error(container?'Choose a document up to 16 MiB.':'Choose a text file up to 4 MiB.');
  const bytes=new Uint8Array(await file.arrayBuffer());
  let text;
  if(ext==='pdf')text=await pdfText(bytes);
  else if(container)text=await officeText(bytes,ext);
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
