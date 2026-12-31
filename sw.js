// 앱 파일(코드)만 보관해 오프라인에서도 열리게 합니다. 필기 데이터는 다루지 않습니다.
const NAME='my-paper-diary-v10', FILES=['./','index.html','style.css','app.js','sync.js','firebase-sdk.js','manifest.webmanifest','icon-180.png','icon-192.png','icon-512.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(NAME).then(c=>c.addAll(FILES.map(f=>new Request(f,{cache:'reload'})))).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(n=>n.startsWith('my-paper-diary-')&&n!==NAME).map(n=>caches.delete(n)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url); if(e.request.method!=='GET'||u.origin!==location.origin||u.searchParams.has('check')) return;
  // 인터넷이 되면 최신 파일을, 안 되거나 3초 넘게 느리면 저장된 파일을 씁니다.
  e.respondWith((async()=>{
    const c=await caches.open(NAME), hit=await c.match(e.request,{ignoreSearch:true});
    const net=fetch(e.request.mode==='navigate'?e.request.url:e.request,{cache:'no-cache'}).then(async r=>{ if(r.ok) await c.put(e.request,r.clone()); else if(hit) return hit; return r; });
    if(!hit) return net;
    e.waitUntil(net.catch(()=>{}));
    return Promise.race([net.catch(()=>hit),new Promise(r=>setTimeout(()=>r(hit),3000))]);
  })());
});
