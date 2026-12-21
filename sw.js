const CACHE='pokedex-firebase-v260';
const CORE=['./','./index.html','./app.js?v=2.6.0','./catalogo.js?v=2.6.0','./chinesas.js?v=2.6.0','./chinese-catalog.js?v=2.6.0','./catalogo.css?v=2.6.0','./acervo-anterior.js','./firebase-config.js','./manifest.webmanifest','./icon-192.png','./icon-512.png'];
// Cada arquivo é guardado separadamente: a falta de um (ex.: ícone) não impede a instalação.
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>Promise.all(CORE.map(u=>c.add(u).catch(()=>{})))).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('pokedex-firebase-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=='GET')return;
  if(u.origin===location.origin){
    e.respondWith(fetch(e.request).then(r=>{if(r.ok){const copy=r.clone();caches.open(CACHE).then(c=>c.put(e.request,copy))}return r}).catch(()=>caches.match(e.request)));
    return;
  }
  // Sprites: primeiro o cache (carregamento imediato), depois a rede.
  if(u.hostname==='raw.githubusercontent.com'&&u.pathname.includes('/PokeAPI/sprites/')){
    e.respondWith(caches.match(e.request).then(cached=>cached||fetch(e.request).then(r=>{if(r.ok){const copy=r.clone();caches.open(CACHE).then(c=>c.put(e.request,copy))}return r})));
  }
});
