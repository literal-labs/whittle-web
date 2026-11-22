import {createRenderer} from './sculpture-renderer.mjs';

let renderer;
self.onmessage=({data})=>{
  if(data.canvas)renderer=createRenderer(data.canvas,data.state);
  else renderer[data.method](...data.args);
};
