import {fileSha256} from './hash.mjs';
onmessage=async ({data:file})=>{
  try {
    let percent=-1;
    const sha256=await fileSha256(file, fraction=>{
      const next=Math.floor(fraction*100);
      if(next!==percent) {percent=next;postMessage({percent});}
    });
    postMessage({sha256});
  } catch(e) { postMessage({error:e.message}); }
};
