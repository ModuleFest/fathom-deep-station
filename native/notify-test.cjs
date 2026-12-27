// Checks the phone reminders in the real game page and the real native bridge, with the phone side mocked.
// Run: npm run build:web && node native/notify-test.cjs [folder for screenshots]
// Needs Playwright with Chromium (npm i -g playwright, or set NODE_PATH).
const path = require('path');
const { chromium } = require('playwright');
const PAGE = 'file://' + path.join(__dirname, '..', 'www', 'index.html');
const SHOTS = process.argv[2];
let failed = 0;
const check = (name, ok, info) => { if (!ok) failed++; console.log((ok ? 'ok    ' : 'FAIL  ') + name + (ok || info === undefined ? '' : '  ' + JSON.stringify(info))); };

function mock(cfg) {
  if (!sessionStorage.getItem('seeded')) {
    sessionStorage.setItem('seeded', '1');
    for (const [k, v] of Object.entries(cfg.store || {})) localStorage.setItem(k, JSON.stringify(v));
  }
  const calls = window.__calls = [], on = window.__on = {};
  let perm = cfg.perm || 'prompt';
  const none = async () => ({});
  if (cfg.web) return;
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios', Plugins: {
    App: { addListener: (ev, f) => { (on[ev] = on[ev] || []).push(f); } },
    Dialog: { confirm: async () => ({ value: false }) },
    FathomGameServices: new Proxy({}, { get: () => none }),
    FathomNotify: {
      state: async () => ({ state: perm }),
      request: async () => { calls.push('request'); perm = cfg.answer || 'granted'; return { state: perm }; },
      schedule: async o => { calls.push('schedule'); window.__plan = o.items; return {}; },
      clear: async () => { calls.push('clear'); },
      openSettings: async () => { calls.push('openSettings'); }
    } } };
}

(async () => {
  const b = await chromium.launch();
  const errors = [];
  async function open(cfg = {}, opt = {}) {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: cfg.locale || 'en-GB', timezoneId: cfg.tz || 'Europe/London' });
    const pg = await ctx.newPage();
    pg.on('pageerror', e => errors.push(e.message));
    await pg.route(/^https?:/, r => r.abort());
    if (cfg.at) await pg.clock.setFixedTime(new Date(cfg.at));
    await pg.addInitScript(mock, cfg);
    await pg.goto(PAGE);
    return { ctx, pg };
  }
  const fire = (pg, ev) => pg.evaluate(e => { for (const f of window.__on[e]) f(); }, ev);
  const local = (pg, ms) => pg.evaluate(t => { const d = new Date(t), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; }, ms);
  async function plan(cfg) {
    const { ctx, pg } = await open(cfg);
    await fire(pg, 'pause');
    const out = [];
    for (const x of await pg.evaluate(() => window.__plan)) out.push({ ...x, when: await local(pg, x.at) });
    return { ctx, pg, out };
  }
  const settings = extra => ({ 'abyssal-settings': { notif: '1', nAsk: '1', ...extra } });
  const id = (out, n) => out.find(x => x.id === n);

  // The groups don't depend on each other, so they run side by side.
  // ---- the schedule ----
  async function schedule() {
    const busy = { login: { last: '2026-12-26', streak: 3 }, daily: { best: {}, runs: {}, last: '2026-12-26', streak: 4 },
      season: { id: '2026-12', xp: 460, cf: [1], cp: [], pass: false }, evGot: [] };
    let r = await plan({ at: '2026-12-27T14:30:00', store: { ...settings(), 'abyssal-meta': busy } });
    check('Sunday afternoon: streak reward today 19:00', id(r.out, 1) && id(r.out, 1).when === '2026-12-27 19:00' && /^Day 4 /.test(id(r.out, 1).title), r.out);
    check('dive streak today 17:00', id(r.out, 3) && id(r.out, 3).when === '2026-12-27 17:00', r.out);
    check('Festive Deep last day, gift not collected', id(r.out, 5) && id(r.out, 5).when === '2026-12-30 12:00', r.out);
    check('next seasonal event starts', id(r.out, 4) && id(r.out, 4).when === '2026-12-31 12:00' && /New Year/.test(id(r.out, 4).title), r.out);
    check('season ends with 2 rewards to claim', id(r.out, 6) && id(r.out, 6).when === '2026-12-31 18:00' && /2\./.test(id(r.out, 6).body), r.out);
    check('come back after 3 and 7 days', id(r.out, 7).when === '2026-12-30 18:00' && id(r.out, 8).when === '2027-01-03 18:00', r.out);
    check('no weekly reminder without progress', !id(r.out, 2), r.out);
    await r.ctx.close();

    const wk = await (async () => { const { ctx, pg } = await open({ at: '2026-12-27T14:30:00' }); const n = await pg.evaluate(() => Math.floor((Math.round(Date.UTC(2026, 11, 27) / 864e5) + 3) / 7)); await ctx.close(); return n; })();
    const full = { ...busy, weekly: { wk, p: 6, m: 1, hist: [] }, season: { ...busy.season } };
    r = await plan({ at: '2026-12-27T14:30:00', store: { ...settings(), 'abyssal-meta': full } });
    check('weekly event Sunday 18:00', id(r.out, 2) && id(r.out, 2).when === '2026-12-27 18:00', r.out);
    // the limit also counts what was already shown today, even after the app was opened in between
    await r.pg.clock.setFixedTime(new Date('2026-12-27T17:30:00'));
    await fire(r.pg, 'resume'); await fire(r.pg, 'pause');
    const log = await r.pg.evaluate(() => JSON.parse(localStorage.getItem('fathom-notif')));
    check('shown reminder still counts today', log.some(x => x.id === 3), log);
    await r.ctx.close();
    const at = h => new Date(`2026-12-27T${h}:00`).getTime();
    r = await plan({ at: '2026-12-27T14:30:00', store: { ...settings(), 'abyssal-meta': full, 'fathom-notif': [{ id: 5, at: at('12:00') }, { id: 4, at: at('12:00') }] } });
    check('two already shown today leaves room for one, the most useful', r.out.filter(x => x.when.startsWith('2026-12-27')).map(x => x.id).join() === '2', r.out);
    await r.ctx.close();

    // every hour of a spread of days, in 3 time zones: never at night, never over 3 a day, ids in range, no repeats
    const bad = []; let plans = 0;
    for (const tz of ['Europe/London', 'America/Los_Angeles', 'Asia/Tokyo']) {
      const { ctx, pg } = await open({ tz, at: '2026-12-27T12:00:00Z', store: { ...settings(), 'abyssal-meta': full } });
      for (const day of ['2026-02-13', '2026-03-28', '2026-10-24', '2026-12-27', '2026-12-31', '2027-01-01']) for (let h = 0; h < 24; h++) {
        await pg.clock.setFixedTime(new Date(`${day}T${String(h).padStart(2, '0')}:30:00Z`));
        const p = await pg.evaluate(() => { localStorage.removeItem('fathom-notif'); return window.FathomHooks.notifyPlan().map(x => ({ id: x.id, h: new Date(x.at).getHours(), d: new Date(x.at).toDateString(), late: x.at <= Date.now(), txt: x.title + x.body })); });
        plans++;
        const per = {}; p.forEach(x => per[x.d] = (per[x.d] || 0) + 1);
        if (!p.length || p.some(x => x.h < 9 || x.h >= 21 || x.late || x.id < 1 || x.id > 20 || /[{}]|undefined|NaN/.test(x.txt)) || Object.values(per).some(n => n > 3) || new Set(p.map(x => x.id)).size !== p.length) bad.push({ tz, day, h, p });
      }
      await ctx.close();
  }
  check(`${plans} plans keep to 09:00-21:00, 3 a day and ids 1-20`, !bad.length, bad.slice(0, 2));

  r = await plan({ at: '2026-12-27T14:30:00', store: { 'abyssal-settings': { notif: '0', nAsk: '1' }, 'abyssal-meta': full } });
  check('switched off: nothing scheduled', r.out.length === 0, r.out);
  await r.ctx.close();
  const en = {};
  for (const lang of ['en', 'fr', 'de', 'es', 'it', 'pt']) {
    r = await plan({ at: '2026-12-27T14:30:00', store: { ...settings({ lang }), 'abyssal-meta': full } });
    if (lang === 'en') r.out.forEach(x => en[x.id] = x);
    else check('translated: ' + lang, r.out.length === Object.keys(en).length && r.out.every(x => x.title !== en[x.id].title && x.body !== en[x.id].body), r.out);
    await r.ctx.close();
  }

  }

  // ---- the first ask ----
  const ask = pg => pg.locator('#pop .nfx');
  async function newGame(pg) {
    await pg.click('#splash'); await pg.click('[data-mode="camp"]');
    await pg.click('[data-p="skip"]'); await pg.click('[data-p="ok"]');           // tips, mission briefing
    check('no ask before the daily reward', await ask(pg).count() === 0);
    await pg.waitForFunction(() => /Daily reward/.test(document.querySelector('#popc h2').textContent) && !document.querySelector('#pop').hidden, null, { timeout: 20000 });
    await pg.click('[data-p="ok"]');
  }
  async function turnOn() {
    const { ctx, pg } = await open({});
    await newGame(pg); await ask(pg).waitFor({ timeout: 10000 });
    check('ask appears, phone not asked yet', !(await pg.evaluate(() => window.__calls.includes('request'))));
    if (SHOTS) await pg.screenshot({ path: path.join(SHOTS, 'notify-ask.png') });
    await pg.click('#pop [data-c="0"]');
    await pg.waitForFunction(() => JSON.parse(localStorage.getItem('abyssal-settings')).notif === '1');
    check('Turn on asks the phone and switches on', await pg.evaluate(() => window.__calls.filter(x => x === 'request').length) === 1);
    await pg.evaluate(() => document.querySelector('#bSet').click()); await pg.locator('#notifRow').scrollIntoViewIfNeeded();
    check('Settings shows On', await pg.locator('#notifSeg .on').textContent() === 'On');
    if (SHOTS) await pg.screenshot({ path: path.join(SHOTS, 'notify-settings.png') });
    await pg.evaluate(() => { window.__calls.length = 0; });
    await pg.click('#notifSeg [data-v="0"]');
    check('switching off clears at once', await pg.evaluate(() => window.__calls.join()) === 'clear');
    await ctx.close();

  }
  async function notNow() {
    const { ctx, pg } = await open({});
    await newGame(pg); await ask(pg).waitFor({ timeout: 10000 }); await pg.click('#pop [data-c="1"]');
    await pg.waitForTimeout(4000);
    check('Not now: phone never asked, ask gone', !(await pg.evaluate(() => window.__calls.includes('request'))) && !(await pg.locator('#pop').isVisible()));
    await pg.reload(); await pg.click('#splash'); await pg.waitForTimeout(7000);
    check('Not now: never asked again', await ask(pg).count() === 0);
    await ctx.close();

  }

  // ---- blocked in the phone's settings ----
  async function blocked() {
    const { ctx, pg } = await open({ perm: 'denied', store: { 'abyssal-settings': { nAsk: '1' } } });
    await pg.evaluate(() => document.querySelector('#bSet').click());
    await pg.click('#notifSeg [data-v="1"]');
    await pg.locator('#notifHelp').waitFor();
    check('blocked: switch goes back to Off with help', await pg.locator('#notifSeg .on').textContent() === 'Off');
    if (SHOTS) await pg.screenshot({ path: path.join(SHOTS, 'notify-blocked.png') });
    await pg.click('#notifSet');
    check('blocked: opens phone settings', await pg.evaluate(() => window.__calls.includes('openSettings')));
    await ctx.close();

  }

  // ---- the web game ----
  async function web() {
    const { ctx, pg } = await open({ web: true });
    check('web: no Settings row', await pg.locator('#notifRow').getAttribute('hidden') !== null);
    await ctx.close();

  }

  await Promise.all([schedule(), turnOn(), notNow(), blocked(), web()]);
  check('no page errors', !errors.length, errors);
  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
