/* Fathom: Deep Station native bridge (iOS + Android app builds only).
 *
 * Loaded by www/index.html before the game script (see native/build-www.mjs).
 * In a browser it does nothing. Inside the Capacitor app it:
 *   - signs in to Game Center / Google Play Games quietly (optional: the game never needs it)
 *   - mirrors achievements and leaderboard scores to the store service
 *   - keeps a cloud copy of the save (iCloud key-value store / Play Games Saved Games)
 *     and offers to restore it on a new phone
 *   - schedules the game's local reminders when the app goes to the background (no server)
 *
 * The game talks to us through its event hook (window.FathomHooks.on, added in v0.29).
 * Store ids come from native/game-services.json, injected as window.FATHOM_GS.
 */
(function () {
  'use strict';
  var Cap = window.Capacitor;
  if (!Cap || !Cap.isNativePlatform || !Cap.isNativePlatform()) return;

  var GS = Cap.Plugins.FathomGameServices;
  var Dialog = Cap.Plugins.Dialog;
  var App = Cap.Plugins.App;
  var CFG = window.FATHOM_GS || { achievements: {}, leaderboards: {} };
  var PLATFORM = Cap.getPlatform(); // 'ios' | 'android'

  var STATE_KEY = 'fathom-native';       // our own bookkeeping, never part of the cloud save
  var SAVE_KEY = 'abyssal-station-save-v1';
  var CLOUD_PREFIX = 'abyssal';          // same keys the in-game save code copies...
  var CLOUD_SKIP = { 'abyssal-settings': 1 }; // ...minus per-device settings
  var MAX_CLOUD_BYTES = 900 * 1024;      // iCloud KV store allows 1 MB per app

  var signedIn = false;
  var st = loadState();

  function loadState() {
    try { return JSON.parse(localStorage.getItem(STATE_KEY)) || {}; } catch (e) { return {}; }
  }
  function saveState() {
    try { localStorage.setItem(STATE_KEY, JSON.stringify(st)); } catch (e) {}
  }
  st.sent = st.sent || {};        // achievement ids already reported
  st.best = st.best || {};        // best score submitted per board
  st.pending = st.pending || {};  // unlocked while offline / signed out
  if (!st.device) { st.device = Math.random().toString(36).slice(2) + Date.now().toString(36); saveState(); }

  function storeId(entry) { return entry ? entry[PLATFORM] : ''; }
  function log() { try { console.log.apply(console, ['[fathom-native]'].concat([].slice.call(arguments))); } catch (e) {} }

  // ---------- language ----------
  // The few texts the phone itself shows (the cloud save question), in the game's six languages.
  // Order: French, German, Spanish, Italian, Portuguese. {n} name, {m} mission, {d} date.
  var LIX = { fr: 0, de: 1, es: 2, it: 3, pt: 4 };
  var TXT = {
    'Continue from cloud save?': ['Reprendre la sauvegarde cloud ?', 'Cloud-Spielstand fortsetzen?', '¿Continuar desde la nube?', 'Continuare dal cloud?', 'Continuar a partir da nuvem?'],
    'A newer save was found in the cloud.': ['Une sauvegarde plus récente a été trouvée dans le cloud.', 'In der Cloud liegt ein neuerer Spielstand.', 'Hay una partida más reciente en la nube.', 'Nel cloud c\'è un salvataggio più recente.', 'Há um jogo guardado mais recente na nuvem.'],
    'We found your saved station in the cloud.': ['Nous avons retrouvé votre station dans le cloud.', 'Wir haben deine gespeicherte Station in der Cloud gefunden.', 'Hemos encontrado tu estación en la nube.', 'Abbiamo trovato la tua stazione nel cloud.', 'Encontrámos a tua estação na nuvem.'],
    '{n}, mission {m}\nSaved {d}': ['{n}, mission {m}\nSauvegarde : {d}', '{n}, Mission {m}\nGespeichert: {d}', '{n}, misión {m}\nGuardada: {d}', '{n}, missione {m}\nSalvata: {d}', '{n}, missão {m}\nGuardado: {d}'],
    'Using it replaces the station on this device.': ['Elle remplacera la station de cet appareil.', 'Er ersetzt die Station auf diesem Gerät.', 'Sustituirá la estación de este dispositivo.', 'Sostituirà la stazione su questo dispositivo.', 'Vai substituir a estação deste dispositivo.'],
    'Use cloud save': ['Utiliser le cloud', 'Cloud verwenden', 'Usar la nube', 'Usa il cloud', 'Usar a nuvem'],
    'Keep this device': ['Garder cet appareil', 'Dieses Gerät behalten', 'Mantener este dispositivo', 'Tieni questo dispositivo', 'Manter este dispositivo'],
    'Start fresh': ['Recommencer', 'Neu anfangen', 'Empezar de cero', 'Ricomincia', 'Começar de novo']
  };
  function lang() {
    var v = 'auto';
    try { v = JSON.parse(localStorage.getItem('abyssal-settings')).lang || 'auto'; } catch (e) {}
    return v === 'auto' ? (navigator.language || 'en').slice(0, 2).toLowerCase() : v;
  }
  function T(s) { var i = LIX[lang()]; return i == null ? s : TXT[s][i]; }

  // ---------- achievements & scores ----------
  function unlock(id) {
    if (st.sent[id]) return;
    var sid = storeId(CFG.achievements[id]);
    if (!st.pending[id]) { st.pending[id] = 1; saveState(); }
    if (!sid || !signedIn) return;          // retried on next sign-in
    GS.unlockAchievement({ id: sid }).then(function () { st.sent[id] = 1; delete st.pending[id]; saveState(); })
      .catch(function (e) { log('unlock failed', id, e && e.message); });
  }
  function score(mode, value) {
    var sid = storeId(CFG.leaderboards[mode]);
    value = Math.floor(Number(value) || 0);
    if (!sid || !signedIn || value <= 0 || value <= (st.best[mode] || 0)) return;
    GS.submitScore({ leaderboardId: sid, score: value }).then(function () { st.best[mode] = value; saveState(); })
      .catch(function (e) { log('score failed', mode, e && e.message); });
  }
  function onGameEvent(type, data) {
    data = data || {};
    if (type === 'achievement' && data.id) unlock(data.id);
    else if (type === 'score' && (!data.board || data.board === 'alltime')) score(data.mode, data.score);
    else if (type === 'mission' && data.score != null) score(data.mode, data.score);
  }
  // The game's code lives inside a block, so its variables (G etc.) are not reachable from here.
  // We rely on its event hook (v0.29+). FathomHooks.state(), if the game provides it, returns
  // {achievements:[ids], mode, score} so we can catch up after a restore or a sign-in.
  function poll() {
    try {
      var h = window.FathomHooks;
      if (!h || typeof h.state !== 'function') return;
      var s = h.state() || {};
      (s.achievements || []).forEach(unlock);
      if (s.mode && s.mode !== 'prac') score(s.mode, s.score);
    } catch (e) {}
  }

  function hookUp() {
    if (window.FathomHooks && window.FathomHooks.on) { window.FathomHooks.on(onGameEvent); return true; }
    return false;
  }
  // fathom-native.js runs before the game script, so wait for the page to finish loading.
  window.addEventListener('DOMContentLoaded', function () {
    if (!hookUp()) log('game has no FathomHooks (needs v0.29+); achievements and scores will not sync');
  });
  setInterval(poll, 15000);

  // ---------- cloud save ----------
  function snapshot() {
    var keys = {};
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (k && k.indexOf(CLOUD_PREFIX) === 0 && !CLOUD_SKIP[k]) keys[k] = localStorage.getItem(k);
    }
    var save = null;
    try { save = JSON.parse(keys[SAVE_KEY] || 'null'); } catch (e) {}
    return {
      v: 1,
      savedAt: (save && save.savedAt) || st.localAt || Date.now(),
      device: st.device,
      summary: save ? { name: save.name || 'Deep Station', mission: save.mi || 0, mode: save.mode || 'camp' } : null,
      keys: keys
    };
  }

  var uploadTimer = null, lastUploaded = '';
  // No uploads until we've checked the cloud copy (or a fresh install could overwrite
  // the player's old-phone save before they're asked about it).
  var cloudReady = false;
  function scheduleUpload(delay) {
    clearTimeout(uploadTimer);
    uploadTimer = setTimeout(upload, delay == null ? 15000 : delay);
  }
  function upload() {
    uploadTimer = null;
    if (!cloudReady) return;
    var snap = snapshot();
    if (!snap.keys[SAVE_KEY]) return;
    var body = JSON.stringify(snap);
    if (body === lastUploaded) return;
    if (body.length > MAX_CLOUD_BYTES) { log('save too large for cloud', body.length); return; }
    GS.cloudSave({ data: body, description: snap.summary ? (snap.summary.name + ' - mission ' + snap.summary.mission) : 'Fathom save' })
      .then(function () { lastUploaded = body; st.cloudAt = snap.savedAt; saveState(); })
      .catch(function (e) { log('cloud save failed', e && e.message); });
  }

  // Watch the game's own localStorage writes; no changes to the game needed.
  var rawSet = Storage.prototype.setItem;
  Storage.prototype.setItem = function (k, v) {
    rawSet.call(this, k, v);
    if (this === localStorage && typeof k === 'string' && k.indexOf(CLOUD_PREFIX) === 0 && !CLOUD_SKIP[k]) {
      if (k === SAVE_KEY) { st.localAt = Date.now(); rawSet.call(localStorage, STATE_KEY, JSON.stringify(st)); }
      scheduleUpload();
    }
  };
  // Flush when the app goes to the background.
  document.addEventListener('visibilitychange', function () { if (document.hidden) upload(); });
  if (App && App.addListener) App.addListener('pause', upload);

  function restore(snap) {
    Object.keys(snap.keys).forEach(function (k) { rawSet.call(localStorage, k, snap.keys[k]); });
    st.localAt = snap.savedAt; st.cloudAt = snap.savedAt; saveState();
    try { sessionStorage.setItem('fathom-restored', '1'); } catch (e) {}
    location.reload();
  }

  function checkCloud() {
    function ready() { cloudReady = true; scheduleUpload(3000); }
    try { if (sessionStorage.getItem('fathom-restored')) { sessionStorage.removeItem('fathom-restored'); ready(); return; } } catch (e) {}
    // Play Games Saved Games needs a signed-in player; iCloud does not.
    if (PLATFORM === 'android' && !signedIn) return;
    GS.cloudLoad().then(function (res) {
      if (!res || !res.data) { ready(); return; }   // first device: push ours up
      var snap; try { snap = JSON.parse(res.data); } catch (e) { return; }
      if (!snap || !snap.keys || !snap.keys[SAVE_KEY]) { ready(); return; }
      var hasLocal = !!localStorage.getItem(SAVE_KEY);
      var localAt = (function () { try { return JSON.parse(localStorage.getItem(SAVE_KEY)).savedAt; } catch (e) { return 0; } })() || st.localAt || 0;
      if (snap.savedAt <= localAt + 60000) { ready(); return; } // ours is as new or newer
      var s = snap.summary || {};
      var when = new Date(snap.savedAt).toLocaleString();
      var info = { n: s.name || 'Deep Station', m: s.mission || 0, d: when };
      var msg = T(hasLocal ? 'A newer save was found in the cloud.' : 'We found your saved station in the cloud.') + '\n\n' +
        T('{n}, mission {m}\nSaved {d}').replace(/\{(\w)\}/g, function (_, k) { return info[k]; }) +
        (hasLocal ? '\n\n' + T('Using it replaces the station on this device.') : '');
      Dialog.confirm({ title: T('Continue from cloud save?'), message: msg, okButtonTitle: T('Use cloud save'), cancelButtonTitle: T(hasLocal ? 'Keep this device' : 'Start fresh') })
        .then(function (r) { if (r.value) restore(snap); else ready(); });
    }).catch(function (e) { log('cloud load failed', e && e.message); });
  }

  // ---------- in-app purchases (Apple StoreKit 2 / Google Play Billing via @capgo/native-purchases) ----------
  // All products are consumables. No server: the store's own verification is trusted, and the game
  // grants a pack only after buy() resolves {ok:true}. Purchases that finish later (Ask to Buy,
  // pending payments) arrive as a 'fathom:grant' window event with {id} that the game listens for.
  var IAP = Cap.Plugins.NativePurchases;
  var PRODUCTS = CFG.products || {};
  var byStoreId = {};
  Object.keys(PRODUCTS).forEach(function (k) { byStoreId[PRODUCTS[k].store] = k; });
  var prices = {};          // pack id -> localised price string from the store
  var buying = {};          // store id -> true while buy() is waiting, so the listener doesn't grant twice
  var granted = st.granted || (st.granted = {}); // transaction ids already granted

  function grantLate(tx) {
    if (!tx || !tx.productIdentifier || buying[tx.productIdentifier]) return;
    var id = byStoreId[tx.productIdentifier], key = tx.transactionId || tx.purchaseToken;
    if (!id || (key && granted[key])) return;
    if (key) { granted[key] = 1; saveState(); }
    window.dispatchEvent(new CustomEvent('fathom:grant', { detail: { id: id } }));
  }

  function loadPrices() {
    if (!IAP) return Promise.resolve(prices);
    var ids = Object.keys(PRODUCTS).map(function (k) { return PRODUCTS[k].store; });
    return IAP.getProducts({ productIdentifiers: ids, productType: 'inapp' }).then(function (r) {
      (r.products || []).forEach(function (p) { var id = byStoreId[p.identifier]; if (id) prices[id] = p.priceString; });
      window.dispatchEvent(new CustomEvent('fathom:prices', { detail: prices }));
      return prices;
    }).catch(function (e) { log('products failed', e && e.message); return prices; });
  }

  function buy(id) {
    var p = PRODUCTS[id];
    if (!IAP || !p) return Promise.resolve({ ok: false, reason: 'This item is not available.' });
    buying[p.store] = true;
    return IAP.purchaseProduct({ productIdentifier: p.store, productType: 'inapp', isConsumable: true })
      .then(function (tx) {
        var key = tx && (tx.transactionId || tx.purchaseToken);
        if (key) { granted[key] = 1; saveState(); }
        upload(); // keep the cloud copy in step with what was bought
        return { ok: true, id: id, price: prices[id] || '' };
      })
      .catch(function (e) {
        var msg = (e && e.message) || '';
        var cancelled = /cancel/i.test(msg) || (e && /cancel/i.test(String(e.code || '')));
        return { ok: false, cancelled: cancelled, reason: cancelled ? '' : (msg || 'The purchase did not go through.') };
      })
      .then(function (r) { delete buying[p.store]; return r; });
  }

  if (IAP && IAP.addListener) IAP.addListener('transactionUpdated', grantLate);


  // ---------- native share sheet ----------
  // share({title, text, url, image}) where image is a data: URL (PNG/JPEG) or a Blob.
  // Writes the picture to the app cache and opens the iOS / Android share sheet with it.
  var SharePl = Cap.Plugins.Share, FS = Cap.Plugins.Filesystem;
  function blobToDataUrl(b) {
    return new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(r.result); }; r.onerror = rej; r.readAsDataURL(b); });
  }
  function share(o) {
    o = o || {};
    if (!SharePl) return Promise.resolve({ ok: false, reason: 'Sharing is not available.' });
    var img = o.image;
    var prep = !img ? Promise.resolve(null)
      : (typeof img === 'string' ? Promise.resolve(img) : blobToDataUrl(img));
    return prep.then(function (dataUrl) {
      if (!dataUrl || !FS) return null;
      var m = /^data:image\/(png|jpe?g);base64,(.*)$/.exec(dataUrl);
      if (!m) return null;
      var name = 'fathom-share-' + Date.now() + '.' + (m[1] === 'png' ? 'png' : 'jpg');
      return FS.writeFile({ path: name, data: m[2], directory: 'CACHE' }).then(function (w) { return w.uri; });
    }).then(function (fileUri) {
      var opts = { title: o.title || 'Fathom: Deep Station', text: o.text || '', dialogTitle: o.title || 'Share' };
      if (fileUri) opts.files = [fileUri];
      if (o.url) { if (fileUri) opts.text = (opts.text ? opts.text + ' ' : '') + o.url; else opts.url = o.url; }
      return SharePl.share(opts);
    }).then(function (r) { return { ok: true, activityType: r && r.activityType }; })
      .catch(function (e) {
        var msg = (e && e.message) || '';
        return { ok: false, cancelled: /cancel/i.test(msg), reason: msg };
      });
  }

  // ---------- local reminders ----------
  // The game decides what to send (window.FathomHooks.notifyPlan()); the phone delivers it.
  // Leaving the app schedules a fresh list, opening it clears everything and resets the icon badge.
  var NT = Cap.Plugins.FathomNotify;
  function ntState(r) { return (r && r.state) || 'denied'; }
  var notify = {
    state: function () { return NT.state().then(ntState); },     // 'granted' | 'denied' | 'prompt'
    request: function () { return NT.request().then(ntState); }, // shows the phone's own permission dialog
    clear: function () { return NT.clear().catch(function (e) { log('reminders clear failed', e && e.message); }); },
    openSettings: function () { return NT.openSettings(); }
  };
  function notifyPause() {
    var h = window.FathomHooks;
    if (!h || !h.notifyPlan) return;
    NT.schedule({ items: h.notifyPlan() }).catch(function (e) { log('reminders failed', e && e.message); });
  }
  function notifyResume() {
    notify.clear();
    if (window.FathomHooks && window.FathomHooks.notifyOpened) window.FathomHooks.notifyOpened();
  }
  if (NT) {
    notify.clear();
    App.addListener('pause', notifyPause);
    App.addListener('resume', notifyResume);
  }

  // ---------- start ----------
  function start() {
    GS.signIn().then(function (r) {
      signedIn = !!(r && r.signedIn);
      if (signedIn) {
        // Re-send anything unlocked while offline or signed out.
        Object.keys(st.pending).forEach(unlock); poll();
      }
    }).catch(function () { signedIn = false; })
      .then(checkCloud);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  loadPrices();

  // ---------- API for the game's menus ----------
  window.fathomNative = {
    available: true,
    platform: PLATFORM,
    serviceName: PLATFORM === 'ios' ? 'Game Center' : 'Google Play Games',
    isSignedIn: function () { return signedIn; },
    signIn: function () {
      return GS.signIn({ interactive: true }).then(function (r) {
        var was = signedIn; signedIn = !!(r && r.signedIn);
        if (signedIn) { Object.keys(st.pending).forEach(unlock); poll(); if (!was && !cloudReady) checkCloud(); }
        return signedIn;
      });
    },
    showLeaderboards: function (mode) { return GS.showLeaderboards({ leaderboardId: mode ? storeId(CFG.leaderboards[mode]) : '' }); },
    showAchievements: function () { return GS.showAchievements(); },
    syncNow: function () { return upload(); },
    // Purchases: buy('p2') -> Promise<{ok, id, price} | {ok:false, cancelled, reason}>.
    // Grant the pack only when ok is true. prices() -> {packId: 'GBP 4.49' style string} once loaded.
    canBuy: !!IAP,
    buy: buy,
    prices: function () { return prices; },
    loadPrices: loadPrices,
    // Share: share({title, text, url, image: dataURL|Blob}) -> Promise<{ok}|{ok:false, cancelled}>.
    canShare: !!SharePl,
    share: share,
    // Local reminders: {state, request, clear, openSettings}, or null when the app build has no reminders plugin.
    notify: NT ? notify : null,
    event: onGameEvent
  };
})();
