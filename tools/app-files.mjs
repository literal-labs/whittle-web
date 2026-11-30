// The offline cache and benchmark snapshots must contain the same browser code.
// Keep the model, Wikipedia downloads and archived runs outside this inventory.
import {readdir} from 'node:fs/promises';
import {join} from 'node:path';

export async function appFiles(root){
  const files=['index.html','style.css','chat.mjs','worker.mjs'];
  async function collect(dir){
    for(const entry of await readdir(join(root,dir),{withFileTypes:true})){
      const path=dir+'/'+entry.name;
      if(entry.isDirectory()&&dir.startsWith('src'))await collect(path);
      if(entry.isFile()&&(/\.(mjs|js|css|woff2|svg|png|wasm|gz)$/.test(path)||
          dir==='bench/fixtures'&&path.endsWith('.json')))files.push(path);
    }
  }
  for(const dir of ['src','assets','kernels','bench','bench/fixtures'])await collect(dir);
  return files.sort();
}

export async function snapshotFiles(root){
  return [...await appFiles(root),'offline-worker.mjs','offline-manifest.mjs','baseline-prerelease-4.json'];
}
