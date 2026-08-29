/* Network first for the app itself so a new version is never stuck behind the
   cache, cache first for icons. Firestore keeps its own offline queue, so this
   only needs to make the page open with no signal. */
var CACHE = 'dough-count-v2';
var SHELL = ['./', './index.html', './app.js', './manifest.json',
             './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png'];

self.addEventListener('install', function(e){
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(function(c){ return c.addAll(SHELL); }).catch(function(){}));
});

self.addEventListener('activate', function(e){
  e.waitUntil(caches.keys().then(function(keys){
    return Promise.all(keys.map(function(k){ return k === CACHE ? null : caches.delete(k); }));
  }).then(function(){ return self.clients.claim(); }));
});

self.addEventListener('fetch', function(e){
  var req = e.request;
  if(req.method !== 'GET') return;
  var url = new URL(req.url);
  if(url.origin !== self.location.origin) return;

  var isShell = req.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname.endsWith('app.js');
  if(isShell){
    // cache:'reload' skips the browser HTTP cache, otherwise GitHub Pages'
    // ten minute max-age keeps serving the previous version after a deploy.
    e.respondWith(
      fetch(req.url, {cache:'reload'}).then(function(res){
        var copy = res.clone();
        caches.open(CACHE).then(function(c){ c.put(req, copy); });
        return res;
      }).catch(function(){
        return caches.match(req).then(function(hit){ return hit || caches.match('./index.html'); });
      })
    );
    return;
  }
  e.respondWith(caches.match(req).then(function(hit){ return hit || fetch(req); }));
});
