// background.js の保存後の処理と、本番の変更への追従を、偽物の Calendar API で動かす
// 実行: node test/background.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load(events, { updatedAfterSave = true } = {}) {
  const calls = [];
  const store = { sync: { clientId: 'x.apps.googleusercontent.com', colorId: '8', titleFormat: '' }, local: {}, session: { token: 't', exp: Date.now() + 3600e3 } };
  const area = (name) => ({
    get: async (keys) => {
      const ks = keys == null ? Object.keys(store[name]) : [].concat(keys);
      return Object.fromEntries(ks.filter((k) => k in store[name]).map((k) => [k, store[name][k]]));
    },
    set: async (v) => { Object.assign(store[name], v); },
    remove: async (ks) => { for (const k of [].concat(ks)) delete store[name][k]; },
  });
  const json = (status, body) => ({ status, ok: status < 300, json: async () => body });
  // 偽物の API：GET 1件・一覧（travelFor 絞り込み / updatedMin）・POST・PATCH
  const fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const method = opts.method || 'GET';
    calls.push({ method, path: u.pathname.replace('/calendar/v3', ''), query: Object.fromEntries(u.searchParams), body: opts.body ? JSON.parse(opts.body) : undefined });
    const m = u.pathname.match(/\/events\/([^/]+)$/);
    if (m && method === 'GET') return events[m[1]] ? json(200, events[m[1]]) : json(404, { error: { message: 'Not Found' } });
    if (m && method === 'PATCH') { Object.assign(events[m[1]], JSON.parse(opts.body)); return json(200, events[m[1]]); }
    if (method === 'POST') { const ev = { id: `new${calls.length}`, ...JSON.parse(opts.body) }; events[ev.id] = ev; return json(200, ev); }
    const pf = u.searchParams.get('privateExtendedProperty');
    let items = Object.values(events);
    if (pf) { const id = pf.split('=')[1]; items = items.filter((e) => e.extendedProperties?.private?.travelFor === id); }
    const um = u.searchParams.get('updatedMin');
    if (um) items = items.filter((e) => Date.parse(e.updated || 0) >= Date.parse(um));
    return json(200, { items, timeZone: 'Asia/Tokyo' });
  };
  const ctx = {
    self: {}, console, URL, URLSearchParams, Date, Math, JSON, Promise, Error, Symbol, Map, Object, Array, String, Number, Boolean,
    crypto: { randomUUID: () => 'u' }, AbortSignal: { timeout: () => undefined }, fetch,
    setTimeout: (fn) => { fn(); return 0; }, // 待ち時間を飛ばす
    importScripts: () => {},
    chrome: {
      storage: { sync: area('sync'), local: area('local'), session: area('session') },
      identity: { getRedirectURL: () => 'https://x.chromiumapp.org/', launchWebAuthFlow: async () => { throw new Error('should not login'); } },
      runtime: { onMessage: { addListener: () => {} }, openOptionsPage: () => {} },
      action: { onClicked: { addListener: () => {} } },
      alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
    },
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../travel.js'), 'utf8'), ctx);
  ctx.self.CalTravel = ctx.CalTravel || ctx.self.CalTravel;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../background.js'), 'utf8'), ctx);
  void updatedAfterSave;
  return { ctx, calls, store, events };
}

const iso = (s) => new Date(s).toISOString();
const parent = (over = {}) => ({ id: 'P', status: 'confirmed', summary: 'サロン', updated: iso('2026-12-12T07:44:36Z'),
  start: { dateTime: '2026-12-12T15:00:00+09:00', timeZone: 'Asia/Tokyo' }, end: { dateTime: '2026-12-12T16:00:00+09:00', timeZone: 'Asia/Tokyo' }, ...over });
const travel = (id, dir, s, e, over = {}) => ({ id, status: 'confirmed', summary: `移動${dir}`, updated: iso('2026-12-12T07:44:18Z'),
  start: { dateTime: s }, end: { dateTime: e }, extendedProperties: { private: { travelFor: 'P', travelDir: dir, travelApp: 'cal-travel' } }, ...over });

(async () => {
  // 1) 1分ごとの追従：本番を14時→15時に動かしたら、行き・帰りが付いて動く（長さは保つ）
  {
    const { ctx, calls, store, events } = load({
      P: parent(),
      A: travel('A', 'before', '2026-12-12T13:50:00+09:00', '2026-12-12T14:00:00+09:00'),
      B: travel('B', 'after', '2026-12-12T15:00:00+09:00', '2026-12-12T15:10:00+09:00'),
      X: travel('X', 'after', '2026-12-12T09:00:00+09:00', '2026-12-12T09:10:00+09:00', { extendedProperties: { private: { travelFor: 'P', travelDir: 'after' } } }), // 拡張が作っていない
    });
    store.local.lastSync = Date.parse('2026-12-12T07:44:00Z');
    await ctx.syncMoved();
    assert.strictEqual(new Date(events.A.start.dateTime).toISOString(), '2026-12-12T05:50:00.000Z');
    assert.strictEqual(new Date(events.A.end.dateTime).toISOString(), '2026-12-12T06:00:00.000Z');
    assert.strictEqual(new Date(events.B.start.dateTime).toISOString(), '2026-12-12T07:00:00.000Z');
    assert.strictEqual(new Date(events.B.end.dateTime).toISOString(), '2026-12-12T07:10:00.000Z');
    assert.strictEqual(events.X.start.dateTime, '2026-12-12T09:00:00+09:00', '拡張が作っていない予定は動かさない');
    assert.ok(store.local.travelResult.message.includes('移動2件を動かしました'));
    assert.ok(!calls.some((c) => c.method === 'PATCH' && c.path.endsWith('/P')), '本番は書き換えない');
    // もう一度回しても、もう合っているので何も書かない
    const before = calls.filter((c) => c.method === 'PATCH').length;
    await ctx.syncMoved();
    assert.strictEqual(calls.filter((c) => c.method === 'PATCH').length, before);
  }
  // 2) 追従：本番を非公開にしたら、移動も非公開になる
  {
    const { ctx, store, events } = load({
      P: parent({ visibility: 'private' }),
      A: travel('A', 'before', '2026-12-12T14:50:00+09:00', '2026-12-12T15:00:00+09:00'),
    });
    store.local.lastSync = Date.parse('2026-12-12T07:44:00Z');
    await ctx.syncMoved();
    assert.strictEqual(events.A.visibility, 'private');
  }
  // 3) ログインが切れている時は、窓を出さずに何もしない
  {
    const { ctx, store, calls } = load({ P: parent() });
    store.session = {};
    await ctx.syncMoved();
    assert.strictEqual(calls.length, 0);
  }
  // 4) 保存後：既存の予定の updated が新しくならなければ、作らずに知らせる
  {
    const { ctx, store, calls } = load({ P: parent({ updated: iso('2026-12-12T07:00:00Z') }) });
    await ctx.runAfterSave({ key: 'k', eventId: 'P', calendarId: 'primary', shift: true, clickedAt: Date.parse('2026-12-12T07:44:30Z'),
      items: [{ direction: 'before', minutes: 10, mode: '自転車', from: '自宅', to: 'サロン' }] });
    assert.ok(!calls.some((c) => c.method === 'POST'));
    assert.match(store.local.travelResult.message, /保存を確かめられませんでした/);
  }
  // 5) 保存後：取り消し済みの予定には付けない
  {
    const { ctx, store, calls } = load({ P: parent({ status: 'cancelled' }) });
    await ctx.runAfterSave({ key: 'k', eventId: 'P', calendarId: 'primary', shift: true, clickedAt: Date.parse('2026-12-12T07:44:30Z'),
      items: [{ direction: 'before', minutes: 10, mode: '自転車' }] });
    assert.ok(!calls.some((c) => c.method === 'POST'));
    assert.match(store.local.travelResult.message, /取り消されている/);
  }
  // 6) 保存後：保存が反映されていれば、移動を作り、既存の移動を合わせる
  {
    const { ctx, store, events } = load({
      P: parent(),
      A: travel('A', 'before', '2026-12-12T13:50:00+09:00', '2026-12-12T14:00:00+09:00'),
    });
    await ctx.runAfterSave({ key: 'k', eventId: 'P', calendarId: 'primary', shift: true, clickedAt: Date.parse('2026-12-12T07:44:30Z'),
      items: [{ direction: 'after', minutes: 10, mode: '自転車', from: 'サロン', to: '自宅' }] });
    assert.strictEqual(new Date(events.A.end.dateTime).toISOString(), '2026-12-12T06:00:00.000Z');
    const made = Object.values(events).find((e) => e.extendedProperties?.private?.travelDir === 'after');
    assert.strictEqual(new Date(made.start.dateTime).toISOString(), '2026-12-12T07:00:00.000Z');
    assert.ok(store.local.travelResult.ok);
  }
  // 7) 保存後（新しい予定）：同じ件名・同じ時刻が2件なら付けない／0件なら見つからないと知らせる
  {
    const p1 = parent({ id: 'P1' });
    const p2 = parent({ id: 'P2' });
    const { ctx, store, calls } = load({ P1: p1, P2: p2 });
    await ctx.runAfterSave({ key: 'n', match: { summary: 'サロン', start: '2026-12-12T06:00:00.000Z', end: '2026-12-12T07:00:00.000Z' }, clickedAt: Date.parse('2026-12-12T07:44:30Z'),
      items: [{ direction: 'before', minutes: 10, mode: '自転車' }] });
    assert.ok(!calls.some((c) => c.method === 'POST'));
    assert.match(store.local.travelResult.message, /複数/);
    const r2 = load({});
    await r2.ctx.runAfterSave({ key: 'n', match: { summary: 'サロン', start: '2026-12-12T06:00:00.000Z', end: '2026-12-12T07:00:00.000Z' }, clickedAt: Date.parse('2026-12-12T07:44:30Z'), items: [{ direction: 'before', minutes: 10, mode: '自転車' }] });
    assert.match(r2.store.local.travelResult.message, /見つけられませんでした/);
  }
  // 8) ゲストも一緒：招待メールを送る形（sendUpdates=all）で作り、自分だけなら送らない
  {
    const { ctx, calls } = load({});
    const p = parent({ attendees: [{ email: 'me@example.com', self: true }, { email: 'a@example.com' }] });
    await ctx.createTravel({ parent: p, items: [{ direction: 'before', minutes: 10, mode: '自転車', withGuests: true }, { direction: 'after', minutes: 10, mode: '自転車' }] });
    const posts = calls.filter((c) => c.method === 'POST');
    assert.strictEqual(posts[0].query.sendUpdates, 'all');
    assert.strictEqual(posts[0].body.attendees.length, 2);
    assert.strictEqual(posts[1].query.sendUpdates, undefined);
    assert.strictEqual(posts[1].body.attendees, undefined);
  }
  console.log('background tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
