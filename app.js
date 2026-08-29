/* Dough Count - shared pizza dough counter.
   Counts live in one Firestore document so every phone sees the same number.
   Taps use atomic increments, so two people tapping at the same second never
   overwrite each other. Without a Firebase config the app still runs, but the
   count stays on the phone it was tapped on. */

var FIREBASE_CONFIG = {
  apiKey: 'AIzaSyAWTul9ZzqNG9TV577nSQYC99UymAapsZk',
  authDomain: 'dough-count-77205.firebaseapp.com',
  projectId: 'dough-count-77205',
  storageBucket: 'dough-count-77205.firebasestorage.app',
  messagingSenderId: '575585797163',
  appId: '1:575585797163:web:50c8381e157a7d53e8966e'
};
var SDK = 'https://www.gstatic.com/firebasejs/10.12.2';
var CLOUD = FIREBASE_CONFIG.apiKey.indexOf('PASTE_') !== 0;

var CURRENT = null, store = null, sync = 'local', confirmReset = false;

function uid(){ return Math.random().toString(36).slice(2,9) + Date.now().toString(36).slice(-4); }
function esc(s){ return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function clock(t){ var d = new Date(t); return ('0'+d.getHours()).slice(-2)+':'+('0'+d.getMinutes()).slice(-2); }

function defaultState(){
  return {
    service: 's'+Date.now(),
    items: [
      {id:'a', name:'Pizza dough', start:60, low:10},
      {id:'b', name:'Veggy',       start:20, low:4},
      {id:'c', name:'Sfilatino',   start:20, low:4}
    ],
    counts: {a:60, b:20, c:20},
    taps: []
  };
}
function normalize(s){
  var d = defaultState();
  if(!s || !Array.isArray(s.items) || !s.items.length) return d;
  var out = {service: s.service||d.service, items: s.items, counts: s.counts||{}, taps: Array.isArray(s.taps)?s.taps:[]};
  out.items.forEach(function(i){ if(typeof out.counts[i.id] !== 'number') out.counts[i.id] = i.start||0; });
  return out;
}

/* ---------- storage backends ---------- */

function localStore(){
  var KEY = 'dough.state.v1', subs = [];
  function get(){
    try { var raw = localStorage.getItem(KEY); return raw ? normalize(JSON.parse(raw)) : defaultState(); }
    catch(e){ return defaultState(); }
  }
  function put(s){
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch(e){}
    subs.forEach(function(f){ f(s); });
  }
  return {
    subscribe: function(f){ subs.push(f); f(get()); },
    tap: function(id, d, undoOf){
      var s = get();
      s.counts[id] = (s.counts[id]||0) + d;
      s.taps.push({e:uid(), i:id, d:d, t:Date.now(), u:undoOf||null});
      if(s.taps.length > 500) s.taps = s.taps.slice(-100);
      put(s);
    },
    clearTaps: function(){
      var s = get();
      s.taps = [];          // counts is not touched here, on purpose
      put(s);
    },
    save: function(items, newService){
      var s = get(), keep = {};
      items.forEach(function(i){ keep[i.id] = 1; });
      var counts = {};
      items.forEach(function(i){
        counts[i.id] = newService ? i.start : (typeof s.counts[i.id]==='number' ? s.counts[i.id] : i.start);
      });
      put({
        service: newService ? 's'+Date.now() : s.service,
        items: items, counts: counts,
        taps: newService ? [] : s.taps.filter(function(t){ return keep[t.i]; })
      });
    }
  };
}

function cloudStore(){
  return Promise.all([
    import(SDK+'/firebase-app.js'),
    import(SDK+'/firebase-auth.js'),
    import(SDK+'/firebase-firestore.js')
  ]).then(function(mods){
    var App = mods[0], Auth = mods[1], F = mods[2];
    var app = App.initializeApp(FIREBASE_CONFIG);
    var db = F.getFirestore(app);
    // Offline queue. Multi tab first so two open tabs do not fight over IndexedDB.
    try {
      var persist = F.enableMultiTabIndexedDbPersistence || F.enableIndexedDbPersistence;
      if(persist) persist(db).catch(function(){});
    } catch(e){}
    return Auth.signInAnonymously(Auth.getAuth(app)).then(function(){
      var ref = F.doc(db, 'dough', 'state');
      return F.getDoc(ref).then(function(snap){
        if(!snap.exists()) return F.setDoc(ref, defaultState()).then(function(){ return ref; });
        return ref;
      });
    }).then(function(ref){
      return {
        subscribe: function(f){
          F.onSnapshot(ref, {includeMetadataChanges:true}, function(snap){
            if(!snap.exists()) return;
            setSync(snap.metadata.hasPendingWrites ? 'saving' : (snap.metadata.fromCache ? 'offline' : 'synced'));
            f(normalize(snap.data()));
          }, function(){ setSync('error'); });
        },
        tap: function(id, d, undoOf){
          var payload = { taps: F.arrayUnion({e:uid(), i:id, d:d, t:Date.now(), u:undoOf||null}) };
          payload['counts.'+id] = F.increment(d);
          F.updateDoc(ref, payload).catch(function(){ setSync('error'); });
          if(CURRENT && CURRENT.taps.length > 500){
            F.updateDoc(ref, {taps: CURRENT.taps.slice(-100)}).catch(function(){});
          }
        },
        clearTaps: function(){
          // updateDoc with a single field. counts is never named here, so it
          // cannot be written. Do NOT turn this into setDoc.
          F.updateDoc(ref, {taps: []}).catch(function(){ setSync('error'); });
        },
        save: function(items, newService){
          var s = CURRENT || defaultState(), keep = {}, counts = {};
          items.forEach(function(i){ keep[i.id] = 1; });
          items.forEach(function(i){
            counts[i.id] = newService ? i.start : (typeof s.counts[i.id]==='number' ? s.counts[i.id] : i.start);
          });
          F.setDoc(ref, {
            service: newService ? 's'+Date.now() : s.service,
            items: items, counts: counts,
            taps: newService ? [] : s.taps.filter(function(t){ return keep[t.i]; })
          }).catch(function(){ setSync('error'); });
        }
      };
    });
  });
}

/* ---------- sync badge ---------- */

function setSync(s){ sync = s; paintSync(); }
function syncText(){
  if(sync==='synced')  return 'Synced with the kitchen';
  if(sync==='saving')  return 'Saving...';
  if(sync==='offline') return 'No signal, taps saved and will sync';
  if(sync==='error')   return 'Cannot reach the kitchen count';
  if(sync==='connecting') return 'Connecting...';
  return 'This phone only, not syncing';
}
function paintSync(){
  var d = document.getElementById('syncdot'), t = document.getElementById('synctext');
  if(!d || !t) return;
  d.className = 'dot ' + (sync==='offline' ? 'saving' : sync==='error' ? 'stuck' : sync);
  t.textContent = syncText();
}

/* ---------- taps ---------- */

function countOf(id){ return (CURRENT && CURRENT.counts[id]) || 0; }
function tap(id, d, undoOf){
  if(d < 0 && countOf(id) <= 0) return false;
  store.tap(id, d, undoOf);
  if(navigator.vibrate){ try { navigator.vibrate(12); } catch(e){} }
  return true;
}
function liveTaps(){
  var taps = (CURRENT && CURRENT.taps) || [];
  return taps.slice().sort(function(a,b){ return a.t - b.t; });
}
function undoLast(){
  var log = liveTaps(), undone = {};
  log.forEach(function(l){ if(l.u) undone[l.u] = 1; });
  for(var i = log.length-1; i >= 0; i--){
    var l = log[i];
    if(l.u || undone[l.e]) continue;
    return tap(l.i, -l.d, l.e);
  }
  return false;
}
function lastAction(){
  var log = liveTaps(), undone = {};
  log.forEach(function(l){ if(l.u) undone[l.u] = 1; });
  for(var i = log.length-1; i >= 0; i--){
    var l = log[i];
    if(l.u || undone[l.e]) continue;
    var n = '';
    CURRENT.items.forEach(function(x){ if(x.id === l.i) n = x.name; });
    return (l.d>0?'+':'') + l.d + ' ' + n + ' at ' + clock(l.t);
  }
  return null;
}

/* ---------- render ---------- */

function level(it, count){
  if(count <= 0) return 'out';
  if(count <= it.low) return 'low';
  return 'ok';
}
function cardHTML(it){
  var count = countOf(it.id), lv = level(it, count);
  var C = 2 * Math.PI * 50;
  var pct = it.start > 0 ? Math.max(0, Math.min(1, count / it.start)) : 0;
  var pill = lv==='out' ? '<span class="pill out">Finished</span>'
           : lv==='low' ? '<span class="pill low">Running low</span>' : '';
  return '<div class="card lvl-'+lv+'" role="button" tabindex="0" data-id="'+esc(it.id)+'" '+
    'aria-label="'+esc(it.name)+', '+count+' left. Activate to remove one.">'+
    '<div class="ringwrap"><svg class="ring" viewBox="0 0 116 116" aria-hidden="true">'+
    '<circle class="ring-bg" cx="58" cy="58" r="50"></circle>'+
    '<circle class="ring-fg" cx="58" cy="58" r="50" stroke-dasharray="'+C.toFixed(1)+'" stroke-dashoffset="'+(C*(1-pct)).toFixed(1)+'" transform="rotate(-90 58 58)"></circle>'+
    '</svg><div class="numwrap"><div class="num">'+count+'</div></div></div>'+
    '<div class="meta"><div class="name">'+esc(it.name)+'</div>'+
    '<div class="sub">of '+it.start+' &middot; low '+it.low+'</div>'+pill+'</div>'+
    '<button class="plus" type="button" data-plus="'+esc(it.id)+'" aria-label="Add one '+esc(it.name)+'">+1</button></div>';
}

function render(){
  if(!CURRENT) return;
  var h = '';
  h += '<div class="head"><div class="brand">Dough <b>Count</b></div>'+
       '<div class="headbtns">'+
       '<button class="ghost" type="button" id="taps">Taps</button>'+
       '<button class="ghost" type="button" id="setup">Setup</button>'+
       '</div></div>';
  h += '<div class="syncrow"><span class="dot" id="syncdot"></span><span id="synctext"></span></div>';
  h += '<div class="cards">' + CURRENT.items.map(cardHTML).join('') + '</div>';

  if(!liveTaps().length){
    h += '<div class="hint">Tap a circle each time one goes out. Use +1 if you tap by mistake. Open Setup at the start of service to set the names and how many you made.</div>';
  }

  var la = lastAction();
  h += '<div class="bar"><span class="lastline">'+(la?esc(la):'No taps yet')+'</span>'+
       '<button class="btn" type="button" id="undo"'+(la?'':' disabled')+'>Undo</button></div>';

  document.getElementById('app').innerHTML = h;
  paintSync();

  document.getElementById('setup').onclick = openSheet;
  document.getElementById('taps').onclick = openTaps;
  var u = document.getElementById('undo');
  if(u) u.onclick = function(){ undoLast(); };

  Array.prototype.forEach.call(document.querySelectorAll('.plus'), function(b){
    b.onclick = function(ev){ ev.stopPropagation(); tap(b.getAttribute('data-plus'), 1); };
  });
  Array.prototype.forEach.call(document.querySelectorAll('.card'), function(c){
    function hit(){
      var id = c.getAttribute('data-id');
      if(!tap(id, -1)) return;
      var fresh = document.querySelector('.card[data-id="'+id+'"]');
      if(fresh){ fresh.classList.add('hit'); setTimeout(function(){ fresh.classList.remove('hit'); }, 220); }
    }
    c.onclick = hit;
    c.onkeydown = function(ev){ if(ev.key===' ' || ev.key==='Enter'){ ev.preventDefault(); hit(); } };
  });
}

/* ---------- taps sheet ---------- */

function openTaps(){
  var root = document.getElementById('sheet-root');
  var log = liveTaps(), undone = {};
  log.forEach(function(l){ if(l.u) undone[l.u] = 1; });

  var out = {}, back = {};
  log.forEach(function(l){
    if(l.u || undone[l.e]) return;
    if(l.d < 0) out[l.i] = (out[l.i]||0) - l.d;
    else back[l.i] = (back[l.i]||0) + l.d;
  });

  var summary = CURRENT.items.map(function(it){
    var gone = out[it.id]||0, added = back[it.id]||0;
    return '<div class="r"><span class="n">'+esc(it.name)+'</span>'+
           '<span class="v"><b>'+countOf(it.id)+'</b> left of '+it.start+
           ' &middot; '+gone+' out'+(added?', '+added+' back':'')+'</span></div>';
  }).join('');

  var rows = log.slice().reverse().map(function(l){
    var n = '';
    CURRENT.items.forEach(function(x){ if(x.id === l.i) n = x.name; });
    var label = l.u ? 'undo' : '';
    return '<div class="row'+(undone[l.e]?' undone':'')+'">'+
           '<span class="d">'+(l.d>0?'+':'')+l.d+'</span>'+
           '<span>'+esc(n)+(label?' <span style="opacity:.6">('+label+')</span>':'')+'</span>'+
           '<span class="t">'+clock(l.t)+'</span></div>';
  }).join('');

  root.innerHTML = '<div class="scrim" id="scrim"><div class="sheet" role="dialog" aria-modal="true" aria-label="Taps">'+
    '<h2>This service</h2><p class="note">Everything tapped since the last reset, newest first.</p>'+
    '<div class="tapsum">'+summary+'</div>'+
    (rows ? '<div class="taplist">'+rows+'</div>'
          : '<p class="note">No taps yet.</p>')+
    (rows ? '<p class="note" style="margin:16px 0 0">Clearing the list wipes the tap history only. Every count on the circles stays exactly where it is. To reset the counts you use Start new service in Setup.</p>' : '')+
    '<div class="sheetbtns">'+
    (rows ? '<button class="btn" type="button" id="cleartaps">Clear list</button>' : '')+
    '<button class="btn primary" type="button" id="closetaps">Close</button>'+
    '</div></div></div>';
  function close(){ root.innerHTML = ''; }
  document.getElementById('closetaps').onclick = close;
  document.getElementById('scrim').onclick = function(ev){ if(ev.target.id === 'scrim') close(); };
  var cb = document.getElementById('cleartaps');
  if(cb){
    var armed = false;
    cb.onclick = function(){
      if(!armed){ armed = true; cb.classList.add('danger'); cb.textContent = 'Tap again to clear'; return; }
      store.clearTaps();
      close();
    };
  }
}

/* ---------- setup sheet ---------- */

function openSheet(){
  var root = document.getElementById('sheet-root');
  var draft = CURRENT.items.map(function(it){
    return {id:it.id, name:it.name, start:it.start, low:it.low, isNew:false};
  });
  function sync_(){
    Array.prototype.forEach.call(root.querySelectorAll('[data-f]'), function(el){
      var ix = +el.getAttribute('data-ix'), f = el.getAttribute('data-f');
      if(!draft[ix]) return;
      if(f === 'name') draft[ix].name = el.value.trim() || draft[ix].name;
      else draft[ix][f] = Math.max(0, parseInt(el.value, 10) || 0);
    });
  }
  function rowsHTML(){
    return draft.map(function(it, ix){
      return '<div class="frow">'+
      '<input type="text" value="'+esc(it.name)+'" data-f="name" data-ix="'+ix+'" aria-label="Name">'+
      '<input type="number" inputmode="numeric" min="0" value="'+it.start+'" data-f="start" data-ix="'+ix+'" aria-label="Made today">'+
      '<input type="number" inputmode="numeric" min="0" value="'+it.low+'" data-f="low" data-ix="'+ix+'" aria-label="Warn at">'+
      '<button class="rowdel" type="button" data-del="'+ix+'" aria-label="Remove '+esc(it.name)+'"'+(draft.length<2?' disabled':'')+'>&times;</button>'+
      '</div>';
    }).join('');
  }
  function close(){ root.innerHTML = ''; }
  function paint(){
    confirmReset = false;
    root.innerHTML = '<div class="scrim" id="scrim"><div class="sheet" role="dialog" aria-modal="true" aria-label="Setup">'+
      '<h2>Setup</h2><p class="note">Name each dough, set how many you made today, and the number where it turns amber. Add or remove lines with the buttons below.</p>'+
      '<div class="frow fhead"><span>Name</span><span>Made</span><span>Warn at</span><span></span></div>'+rowsHTML()+
      '<button class="btn addrow" type="button" id="addrow">+ Add another dough</button>'+
      '<div class="sheetbtns"><button class="btn" type="button" id="cancel">Cancel</button>'+
      '<button class="btn primary" type="button" id="save">Save</button></div>'+
      '<div class="sheetbtns"><button class="btn danger" type="button" id="newsvc">Start new service</button></div>'+
      '</div></div>';
    document.getElementById('cancel').onclick = close;
    document.getElementById('scrim').onclick = function(ev){ if(ev.target.id === 'scrim') close(); };
    document.getElementById('addrow').onclick = function(){
      sync_();
      draft.push({id:'i'+uid(), name:'New dough', start:0, low:0, isNew:true});
      paint();
      var el = root.querySelector('[data-f="name"][data-ix="'+(draft.length-1)+'"]');
      if(el){ el.focus(); el.select(); }
    };
    Array.prototype.forEach.call(root.querySelectorAll('[data-del]'), function(b){
      b.onclick = function(){
        if(draft.length < 2) return;
        sync_(); draft.splice(+b.getAttribute('data-del'), 1); paint();
      };
    });
    document.getElementById('save').onclick = function(){
      sync_(); close();
      store.save(draft.map(function(it){ return {id:it.id, name:it.name, start:it.start, low:it.low}; }), false);
    };
    var nb = document.getElementById('newsvc');
    nb.onclick = function(){
      if(!confirmReset){ confirmReset = true; nb.textContent = 'Tap again to reset all counts'; return; }
      sync_(); close();
      store.save(draft.map(function(it){ return {id:it.id, name:it.name, start:it.start, low:it.low}; }), true);
    };
  }
  paint();
}

/* ---------- boot ---------- */

function start(s){
  store = s;
  store.subscribe(function(state){ CURRENT = state; render(); });
}
if(CLOUD){
  setSync('connecting');
  CURRENT = defaultState(); render();
  cloudStore().then(start).catch(function(){
    setSync('local');
    start(localStore());
  });
} else {
  setSync('local');
  start(localStore());
}

if('serviceWorker' in navigator){
  window.addEventListener('load', function(){
    navigator.serviceWorker.register('./sw.js').catch(function(){});
  });
}
