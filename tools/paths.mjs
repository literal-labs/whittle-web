// Where the command-line tools look for things, shared so they all agree.
//
// Models: $WHITTLE_MODELS, or ~/models/whittle. A tool's --model option still wins.
// Chrome: --chrome, then $CHROME_BIN, then Chrome's macOS app, then google-chrome,
// chromium or chromium-browser on PATH.
import {existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {delimiter,join} from 'node:path';

export const releaseModelName='whittle-9b.whittlebin';

export function modelsDir(){
  const dir=process.env.WHITTLE_MODELS;
  return dir?dir.replace(/^~(?=$|\/)/,homedir()):join(homedir(),'models','whittle');
}

export const defaultModel=()=>join(modelsDir(),releaseModelName);

const macChrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const pathNames=['google-chrome','google-chrome-stable','chromium','chromium-browser'];

export function findChrome(option){
  if(option)return option;
  if(process.env.CHROME_BIN)return process.env.CHROME_BIN;
  if(process.platform==='darwin'&&existsSync(macChrome))return macChrome;
  for(const dir of (process.env.PATH??'').split(delimiter).filter(Boolean))
    for(const name of pathNames)if(existsSync(join(dir,name)))return join(dir,name);
  throw Error('Chrome was not found. Pass --chrome PATH or set CHROME_BIN.');
}
