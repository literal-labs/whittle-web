import {readFile,writeFile} from 'node:fs/promises';
const {packages}=JSON.parse(await readFile('package-lock.json','utf8'));
const notices=[];
for(const [path,pkg] of Object.entries(packages)){
  if(!path||pkg.dev)continue;
  notices.push(path.slice('node_modules/'.length)+' '+pkg.version+'\n'+await readFile(path+'/LICENSE','utf8'));
}
await writeFile('../../assets/prosemirror-LICENSE.txt',notices.join('\n'));
