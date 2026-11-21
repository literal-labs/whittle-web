import {revision,files} from './offline-manifest.mjs';

const base=new URL('./',self.location.href);
const prefix='whittle-shell:'+base.pathname+':';
const cacheName=prefix+revision;
const urls=new Map(Object.entries(files).map(([name,hash])=>[new URL(name,base).href,hash]));

self.addEventListener('install',event=>event.waitUntil((async()=>{
  const cache=await caches.open(cacheName);
  try{
    await Promise.all([...urls].map(async([url,hash])=>{
      const response=await fetch(new Request(url,{cache:'reload',credentials:'same-origin'}));
      if(!response.ok)throw Error('Could not save '+url);
      const bytes=await response.clone().arrayBuffer();
      const digest=await crypto.subtle.digest('SHA-256',bytes);
      const hex=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
      if(hex!==hash)throw Error('App version changed during offline setup.');
      await cache.put(url,response);
    }));
  }catch(error){await caches.delete(cacheName);throw error;}
})()));

self.addEventListener('activate',event=>event.waitUntil((async()=>{
  for(const key of await caches.keys())if(key.startsWith(prefix)&&key!==cacheName)await caches.delete(key);
  await self.clients.claim();
})()));

self.addEventListener('fetch',event=>{
  const request=event.request,url=new URL(request.url);
  if(request.method!=='GET'||url.origin!==base.origin)return;
  if(url.pathname===base.pathname || url.pathname===base.pathname+'index.html')url.href=new URL('index.html',base).href;
  else if(/^\?v=release-\d+$/.test(url.search))url.search='';
  if(!urls.has(url.href))return;
  event.respondWith(caches.open(cacheName).then(async cache=>(await cache.match(url.href))??fetch(request)));
});
