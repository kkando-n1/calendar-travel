// 認証とカレンダーAPIの呼び出し（トークンはここだけが持ち、画面側には渡さない）
importScripts('travel.js');

const API = 'https://www.googleapis.com/calendar/v3';
// 予定の読み書きだけ。カレンダー自体の設定（calendars.get 等）はこの権限では呼べない
const SCOPE = 'https://www.googleapis.com/auth/calendar.events';

class AppError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// launchWebAuthFlow の英語エラーを日本語に
function authMessage(raw) {
  const s = String(raw || '');
  if (/did not approve|canceled|closed/i.test(s)) return 'Googleのログインが中断されました。もう一度お試しください。';
  if (/access_denied/i.test(s)) return 'Googleがアクセスを拒否しました。OAuth同意画面が「外部」の場合は、テストユーザーに自分のアカウントを追加してください。';
  if (/redirect_uri_mismatch/i.test(s)) return 'リダイレクトURIが一致しません。設定画面に出ているURIを Cloud Console に貼り直してください。';
  return `Googleへのログインに失敗しました（${s}）`;
}

async function authFlow(interactive) {
  const { clientId } = await chrome.storage.sync.get('clientId');
  if (!clientId) throw new AppError('NO_CLIENT_ID', '最初に設定画面でクライアントIDを登録してください。');
  const { loginHint } = await chrome.storage.local.get('loginHint');
  const state = crypto.randomUUID();
  const p = new URLSearchParams({
    client_id: clientId,
    response_type: 'token',
    redirect_uri: chrome.identity.getRedirectURL(),
    scope: SCOPE,
    state,
  });
  if (!interactive) p.set('prompt', 'none');
  if (loginHint) p.set('login_hint', loginHint);

  let redirected;
  try {
    redirected = await chrome.identity.launchWebAuthFlow({
      url: `https://accounts.google.com/o/oauth2/v2/auth?${p}`,
      interactive,
      // 非対話の取り直しで、Googleのページが読み込まれた瞬間に打ち切られないようにする
      ...(interactive ? {} : { abortOnLoadForNonInteractive: false, timeoutMsForNonInteractive: 5000 }),
    });
  } catch (e) {
    throw new AppError('AUTH', authMessage(e?.message));
  }
  const frag = new URLSearchParams(new URL(redirected).hash.slice(1));
  if (frag.get('error')) throw new AppError('AUTH', authMessage(frag.get('error')));
  if (frag.get('state') !== state) throw new AppError('AUTH', 'ログインの応答を確認できませんでした。もう一度お試しください。');
  const token = frag.get('access_token');
  if (!token) throw new AppError('AUTH', 'Googleへのログインに失敗しました。');
  const exp = Date.now() + (Number(frag.get('expires_in') || 3600) - 60) * 1000;
  await chrome.storage.session.set({ token, exp });
  return token;
}

// quiet: 裏で定期的に動く時。ログインの窓は出さず、黙って取り直せなければ諦める
async function getToken(quiet = false) {
  const { token, exp } = await chrome.storage.session.get(['token', 'exp']);
  if (token && exp > Date.now()) return token;
  try {
    return await authFlow(false);
  } catch (e) {
    if (e.code === 'NO_CLIENT_ID' || quiet) throw e;
    return authFlow(true);
  }
}

async function api(path, { method = 'GET', body, retry = true, quiet = false } = {}) {
  const token = await getToken(quiet);
  // 通信が止まった時に、画面が「登録中…」のまま閉じられなくならないよう、20秒で打ち切る
  let res;
  try {
    res = await fetch(API + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    const timeout = e?.name === 'TimeoutError';
    // 書き込みの打ち切りは、Google側では登録できている場合がある
    throw new AppError(timeout ? 'TIMEOUT' : 'NETWORK', `${timeout ? 'カレンダーの応答が20秒なかったため打ち切りました。' : 'カレンダーに接続できませんでした。'}${method === 'GET' ? '' : '登録できている場合があるので、カレンダーで確かめてから押し直してください。'}`);
  }
  if (res.status === 401 && retry) {
    await chrome.storage.session.remove(['token', 'exp']);
    return api(path, { method, body, retry: false, quiet });
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new AppError(`HTTP_${res.status}`, data?.error?.message || `カレンダーAPIエラー（${res.status}）`);
  return data;
}

const enc = encodeURIComponent;

// 画面から読んだカレンダーIDで取れなければ（404のときだけ）メインカレンダーで探し直す
async function getEvent({ calendarId, eventId }) {
  if (calendarId && calendarId !== 'primary') {
    try {
      return await api(`/calendars/${enc(calendarId)}/events/${enc(eventId)}`);
    } catch (e) {
      if (e.code !== 'HTTP_404') throw e;
    }
  }
  return api(`/calendars/primary/events/${enc(eventId)}`);
}

async function listLinked({ eventId, quiet = false }) {
  const q = new URLSearchParams({ privateExtendedProperty: `travelFor=${eventId}`, maxResults: '20' });
  const data = await api(`/calendars/primary/events?${q}`, { quiet });
  const items = (data.items || [])
    .filter((e) => e.status !== 'cancelled')
    .sort((a, b) => (a.start.dateTime || '').localeCompare(b.start.dateTime || ''));
  // timeZone はカレンダー自体の表示タイムゾーン（予定を作った人のものではない）
  return { items, timeZone: data.timeZone };
}

// 1件ずつ登録し、成否を件ごとに返す（途中で失敗しても、できた分を画面が把握できるように）
async function createTravel({ parent, items, parentCal }) {
  // 色の設定が読めなくても、登録は既定色で続ける
  const { colorId = '8', titleFormat = '' } = await chrome.storage.sync.get(['colorId', 'titleFormat']).catch(() => ({}));
  const results = [];
  let stop = null;
  for (const item of items) {
    // ログインを中断したら、残りの件でログイン窓を開き直さない
    if (stop) {
      results.push({ direction: item.direction, ok: false, error: stop });
      continue;
    }
    try {
      const ev = self.CalTravel.buildEvent(parent, item, { colorId: colorId || undefined, titleFormat, parentCal: parentCal && parentCal !== 'primary' ? parentCal : undefined });
      // ゲストを招待する移動は、本番と同じように招待メールを送る
      const path = ev.attendees?.length ? '/calendars/primary/events?sendUpdates=all' : '/calendars/primary/events';
      results.push({ direction: item.direction, ok: true, event: await api(path, { method: 'POST', body: ev }) });
    } catch (e) {
      results.push({ direction: item.direction, ok: false, error: e.message || String(e) });
      if (e.code === 'AUTH' || e.code === 'NO_CLIENT_ID') stop = e.message;
    }
  }
  return results;
}

// 本番の予定を作ってから、それに紐付く移動を作る。
// 本番が作れなければ移動は1件も作らない（例外で返す）。本番ができた後の移動の失敗は件ごとに返す
async function createWithTravel({ main, items }) {
  if (!main?.start?.dateTime || !main?.end?.dateTime) throw new AppError('BAD_INPUT', '本番の予定の日時が読めませんでした。');
  // 画面から来た値のうち、予定の中身として使う欄だけを送る
  const body = { start: main.start, end: main.end };
  if (main.summary) body.summary = String(main.summary);
  if (main.location) body.location = String(main.location);
  const parent = await api('/calendars/primary/events', { method: 'POST', body });
  // 本番ができた後は例外で終わらせない（画面が「本番の作成に失敗」と受け取り、押し直しで本番を二重に作るため）
  let results;
  try {
    results = await createTravel({ parent, items });
  } catch (e) {
    results = items.map((i) => ({ direction: i.direction, ok: false, error: e.message || String(e) }));
  }
  return { parent, results };
}

// 新しく予定を作る時に、カレンダー自体のタイムゾーンを知る（events.list の応答に入っている）
async function calendarTz() {
  const data = await api('/calendars/primary/events?maxResults=1');
  return { timeZone: data.timeZone };
}

// ---------- Googleの編集画面で「保存」を押した後の処理 ----------
// 画面からは保存の直前に依頼だけを受け取り、すぐに返す（Googleの保存を止めない）。
// 保存が終わるのを待って本番を取り直し、紐付いた移動の時刻合わせと、新しい移動の作成をする。
// 結果は storage.local の travelResult に書き、表示画面の content script が知らせる。
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T = () => self.CalTravel;

async function report(ok, message) {
  await chrome.storage.local.set({ travelResult: { at: Date.now(), ok, message } });
}

// 既にある予定：保存が反映された（updated が保存を押した時刻より後になった）ことを確かめられた時だけ進む。
// 画面を離れたことは、保存できた印として使わない（確認ダイアログで戻って破棄した場合もあるため）
async function waitExisting({ calendarId, eventId, clickedAt }) {
  for (let i = 0; i < 8; i++) {
    await sleep(1500);
    const ev = await getEvent({ calendarId, eventId });
    if (ev.status === 'cancelled') throw new AppError('CANCELLED', 'この予定は取り消されているため、移動は付けませんでした。');
    if (Date.parse(ev.updated) >= clickedAt - 3000) return ev;
  }
  throw new AppError('NOT_SAVED', '本番の保存を確かめられませんでした。必要なら、予定を開いて「移動を追加」から足してください。');
}

// 新しい予定：押した時刻より後に更新された予定から、件名と開始・終了が一致するものを探す。
// 0件か2件以上なら、推測で付けない
async function waitNew({ match, clickedAt }) {
  const q = new URLSearchParams({ updatedMin: new Date(clickedAt - 15000).toISOString(), showDeleted: 'false', maxResults: '50', orderBy: 'updated' });
  for (let i = 0; i < 10; i++) {
    await sleep(2000);
    const data = await api(`/calendars/primary/events?${q}`);
    const hits = (data.items || []).filter((ev) => T().matchesSaved(ev, match));
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) throw new AppError('AMBIGUOUS', '同じ件名・同じ時刻の予定が複数あり、どれに付けるか決められませんでした。');
  }
  throw new AppError('NOT_FOUND', '保存された予定を見つけられませんでした（保存が終わっていない可能性があります）。');
}

// 紐付いた移動を本番の新しい時刻に合わせる（この拡張が作ったものだけ）
async function shiftLinked(parent, { times = true, quiet = false } = {}) {
  const { items } = await listLinked({ eventId: parent.id, quiet });
  let moved = 0;
  for (const tr of items) {
    const priv = tr.extendedProperties?.private || {};
    if (priv.travelApp !== T().APP_TAG || priv.travelFor !== parent.id) continue;
    const w = times ? T().shiftedWindow(tr, parent) : null;
    const body = {};
    if (w && (+w.start !== +new Date(tr.start.dateTime) || +w.end !== +new Date(tr.end.dateTime))) {
      const tz = parent.start.timeZone || tr.start.timeZone;
      body.start = { dateTime: w.start.toISOString(), ...(tz ? { timeZone: tz } : {}) };
      body.end = { dateTime: w.end.toISOString(), ...(tz ? { timeZone: tz } : {}) };
    }
    // 本番の公開設定にも合わせる（非公開なら移動も非公開、それ以外なら既定に戻す）
    const wantVis = parent.visibility === 'private' || parent.visibility === 'confidential' ? 'private' : 'default';
    if ((tr.visibility || 'default') !== wantVis) body.visibility = wantVis;
    if (!Object.keys(body).length) continue;
    await api(`/calendars/primary/events/${enc(tr.id)}`, { method: 'PATCH', body, quiet });
    moved++;
  }
  return moved;
}

// 同じ編集画面で「保存」が2回押された時（1回目が入力エラーで通らなかった等）は、新しい方だけを生かす
const activeJobs = new Map();

async function runAfterSave(job) {
  const token = Symbol('job');
  activeJobs.set(job.key, token);
  const current = () => activeJobs.get(job.key) === token;
  try {
    const parent = job.eventId ? await waitExisting(job) : await waitNew(job);
    if (!current()) return;
    if (!parent.start?.dateTime) throw new AppError('ALL_DAY', '終日の予定には移動を付けられません。');
    // 紐付いた移動は、時刻を追従する設定がオフでも公開設定だけは本番に合わせる
    const moved = job.eventId ? await shiftLinked(parent, { times: job.shift }) : 0;
    const results = job.items?.length ? await createTravel({ parent, items: job.items, parentCal: job.calendarId }) : [];
    const ok = results.filter((r) => r.ok).length;
    const failed = results.filter((r) => !r.ok);
    const parts = [];
    if (ok) parts.push(`移動を${ok}件登録しました`);
    if (moved) parts.push(`紐付いた移動${moved}件を本番の時刻・公開設定に合わせました`);
    if (failed.length) parts.push(`${failed.length}件は失敗しました（${failed[0].error}）。予定を開いて「移動を追加」から足してください`);
    if (parts.length) await report(!failed.length, `「${parent.summary || '（無題）'}」：${parts.join('。')}。`);
  } catch (e) {
    if (current()) await report(false, `移動は登録していません：${e.message || e}`);
  } finally {
    if (current()) activeJobs.delete(job.key);
  }
}

function queueAfterSave(job) {
  // 応答は待たずに返す（画面はすぐに閉じるため）
  runAfterSave({ ...job, clickedAt: job.clickedAt || Date.now() });
  return Promise.resolve(true);
}

// ---------- 本番の予定がどこで変わっても、移動を付いていかせる ----------
// カレンダー上でドラッグした・ポップアップで変えた・スマホで変えた、なども拾うため、
// 1分ごとに「前回から更新された予定」を見て、紐付いた移動の時刻と公開設定を本番に合わせる。
// ログインの窓は出さない（トークンが切れていれば、次にパネルを使った時から再開する）
async function syncMoved() {
  const { clientId } = await chrome.storage.sync.get('clientId');
  if (!clientId) return;
  const { lastSync } = await chrome.storage.local.get('lastSync');
  const now = Date.now();
  // 初回は直近30分、以降は前回から（取りこぼさないよう1分重ねる）
  const since = Math.max((lastSync || now - 30 * 60000) - 60000, now - 24 * 3600000);
  const q = new URLSearchParams({ updatedMin: new Date(since).toISOString(), showDeleted: 'false', maxResults: '100', orderBy: 'updated' });
  let data;
  try {
    data = await api(`/calendars/primary/events?${q}`, { quiet: true });
  } catch {
    return; // ログイン切れ・通信エラー。次の回にもう一度
  }
  let moved = 0;
  const names = [];
  for (const ev of data.items || []) {
    if (ev.status === 'cancelled' || !ev.start?.dateTime) continue;
    if (ev.extendedProperties?.private?.travelApp === T().APP_TAG) continue; // 移動そのものは見ない
    try {
      const n = await shiftLinked(ev, { quiet: true });
      if (n) { moved += n; names.push(ev.summary || '（無題）'); }
    } catch { /* この予定は次の回に */ }
  }
  await chrome.storage.local.set({ lastSync: now });
  if (moved) await report(true, `「${names.join('」「')}」の変更に合わせて、移動${moved}件を動かしました。`);
}
// 同時に2回走らせない。走っている間に頼まれたら、終わった後にもう1回だけ走らせる
let syncing = null;
let syncAgain = false;
function syncSoon() {
  if (syncing) { syncAgain = true; return syncing; }
  syncing = (async () => {
    do { syncAgain = false; await syncMoved(); } while (syncAgain);
  })().finally(() => { syncing = null; });
  return syncing;
}
// カレンダーの画面で操作した直後に、画面から呼ばれる（数秒で追従させるため）
function syncNow() {
  syncSoon();
  return Promise.resolve(true);
}
// スマホなど、この画面の外で変えた時のための保険
chrome.alarms.create('cal-travel-sync', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'cal-travel-sync') syncSoon(); });

// この拡張が作った、指定の予定に紐付く移動予定だけを消す
async function deleteEvent({ eventId, parentId }) {
  const ev = await api(`/calendars/primary/events/${enc(eventId)}`);
  const priv = ev.extendedProperties?.private || {};
  if (priv.travelApp !== self.CalTravel.APP_TAG || priv.travelFor !== parentId) {
    throw new AppError('NOT_TRAVEL', 'この拡張で作った移動予定ではないため、削除しませんでした。');
  }
  await api(`/calendars/primary/events/${enc(eventId)}`, { method: 'DELETE' });
  return true;
}

// calendar.events の権限で呼べる events.list で接続を確かめる。
// summary はカレンダー名（既定ではメールアドレスだが、名前を変えていれば別の文字列）
async function test() {
  await chrome.storage.session.remove(['token', 'exp']);
  const data = await api('/calendars/primary/events?maxResults=1');
  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.summary || '');
  if (isEmail) await chrome.storage.local.set({ loginHint: data.summary });
  return { calendarName: data.summary, timeZone: data.timeZone };
}

const handlers = { getEvent, listLinked, createTravel, createWithTravel, calendarTz, deleteEvent, test, queueAfterSave, syncNow };

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'openOptions') {
    chrome.runtime.openOptionsPage();
    return false;
  }
  const fn = handlers[msg?.type];
  if (!fn) return false;
  fn(msg)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((e) => sendResponse({ ok: false, code: e.code || 'ERROR', error: e.message || String(e) }));
  return true;
});

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
