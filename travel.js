// 画面にもAPIにも依存しない計算部分（content.js・background.js・テストで共用）
(function (root) {
  const MODES = [
    { key: '電車', emoji: '🚃', maps: 'transit' },
    { key: '新幹線', emoji: '🚄', maps: 'transit' },
    { key: 'バス', emoji: '🚌', maps: 'transit' },
    { key: 'タクシー', emoji: '🚕', maps: 'driving' },
    { key: '車', emoji: '🚗', maps: 'driving' },
    { key: '徒歩', emoji: '🚶', maps: 'walking' },
    { key: '自転車', emoji: '🚲', maps: 'bicycling' },
    { key: '飛行機', emoji: '✈️', maps: '' },
    { key: 'その他', emoji: '📍', maps: '' },
  ];
  const DURATIONS = [10, 15, 20, 30, 45, 60, 90, 120, 180];
  const APP_TAG = 'cal-travel';

  const modeInfo = (key) => MODES.find((m) => m.key === key) || MODES[MODES.length - 1];

  function fmtDur(min) {
    if (min < 60) return `${min}分`;
    const h = Math.floor(min / 60);
    const m = min % 60;
    return m ? `${h}時間${m}分` : `${h}時間`;
  }

  // 予定の前なら「開始の◯分前〜開始」、後なら「終了〜終了の◯分後」
  function travelWindow(parent, direction, minutes) {
    const ms = minutes * 60000;
    if (direction === 'before') {
      const end = new Date(parent.start.dateTime);
      return { start: new Date(end.getTime() - ms), end };
    }
    const start = new Date(parent.end.dateTime);
    return { start, end: new Date(start.getTime() + ms) };
  }

  // タイトルの書式で使える差し込み。設定画面のボタンと説明もこの表から作る
  const TITLE_TOKENS = [
    { key: '{出発}', desc: '出発地' },
    { key: '{到着}', desc: '到着地' },
    { key: '{手段}', desc: '移動手段（電車など）' },
    { key: '{所要}', desc: '所要時間（30分など）' },
    { key: '{行き帰り}', desc: '「行き」か「帰り」' },
  ];
  const TITLE_MAX = 200;

  // format が空なら既定の「移動：A → B（電車）」（絵文字は入れない）。
  // format があれば差し込みを置き換える（出発地・到着地が空なら「？」）
  function buildTitle({ mode, from, to, minutes, direction }, format) {
    const m = modeInfo(mode);
    const f = String(format || '').trim();
    if (!f) {
      const route = from || to ? `：${from || '？'} → ${to || '？'}` : '';
      return `移動${route}（${m.key}）`;
    }
    const values = {
      '{出発}': from || '？',
      '{到着}': to || '？',
      '{手段}': m.key,
      '{絵文字}': m.emoji,
      '{所要}': minutes ? fmtDur(minutes) : '',
      '{行き帰り}': direction === 'after' ? '帰り' : direction === 'before' ? '行き' : '',
    };
    return f.replace(/\{(出発|到着|手段|絵文字|所要|行き帰り)\}/g, (k) => values[k]).slice(0, TITLE_MAX);
  }

  // 登録地点（{label, address, private}）が付いていれば住所で引く。
  // 非公開の地点（自宅など）が片方でも入っていれば、住所が予定に残らないよう経路リンクを作らない
  const addrOf = (label, place) => (place && place.address) || label;
  const isPrivate = (item) => Boolean(item.fromPlace?.private || item.toPlace?.private);

  // 予定の「場所」欄。公開してよい登録地点なら住所、非公開なら名前だけ
  const locOf = (label, place) => (place && !place.private && place.address) || label;

  function mapsUrl({ mode, from, to, fromPlace, toPlace }) {
    if (!from || !to || isPrivate({ fromPlace, toPlace })) return '';
    const p = new URLSearchParams({ api: '1', origin: addrOf(from, fromPlace), destination: addrOf(to, toPlace) });
    const tm = modeInfo(mode).maps;
    if (tm) p.set('travelmode', tm);
    return `https://www.google.com/maps/dir/?${p}`;
  }

  // 親の予定（Calendar APIの event）と入力1件から、登録する移動予定を組み立てる
  function buildEvent(parent, item, opts = {}) {
    const win = travelWindow(parent, item.direction, item.minutes);
    const tz = parent.start.timeZone || parent.end.timeZone;
    const url = mapsUrl(item);
    const head = [
      `移動手段: ${modeInfo(item.mode).key}`,
      item.from && `出発: ${item.from}`,
      item.to && `到着: ${item.to}`,
      `所要: ${fmtDur(item.minutes)}`,
      item.memo && `メモ: ${item.memo}`,
    ].filter(Boolean);
    const tail = [
      `${item.direction === 'before' ? '行き先' : '帰り元'}の予定: ${parent.summary || '（無題）'}`,
      parent.htmlLink,
      url && `経路: ${url}`,
    ].filter(Boolean);

    const ev = {
      summary: buildTitle(item, opts.titleFormat),
      description: `${head.join('\n')}\n\n${tail.join('\n')}`,
      start: { dateTime: win.start.toISOString(), ...(tz ? { timeZone: tz } : {}) },
      end: { dateTime: win.end.toISOString(), ...(tz ? { timeZone: tz } : {}) },
      extendedProperties: {
        // travelCal：本番がメイン以外のカレンダーにある時に、移動から本番を引くため
        private: { travelFor: parent.id, travelDir: item.direction, travelApp: APP_TAG, ...(opts.parentCal ? { travelCal: opts.parentCal } : {}) },
      },
      // 行きは通知を残す（出発の合図）。帰りは本体の通知と重なるので消す
      reminders: item.direction === 'before' ? { useDefault: true } : { useDefault: false, overrides: [] },
    };
    if (item.to && item.direction === 'before') ev.location = locOf(item.to, item.toPlace);
    if (item.from && item.direction === 'after') ev.location = locOf(item.from, item.fromPlace);
    if (opts.colorId) ev.colorId = opts.colorId;
    // 「ゲストも一緒」：本番のゲストを移動の予定にも招待する（会議室などの設備は除く。自分は出席にしておく）
    // guestEmails があれば、その中で選ばれた人だけ（自分は常に入れる）。無ければ全員（前の版で決めた内容との互換）
    if (item.withGuests) {
      const pick = Array.isArray(item.guestEmails) ? new Set(item.guestEmails.map((e) => String(e).toLowerCase())) : null;
      const guests = (parent.attendees || []).filter((a) => !a.resource && a.email && (a.self || !pick || pick.has(a.email.toLowerCase())));
      if (guests.some((a) => !a.self)) ev.attendees = guests.map((a) => (a.self ? { email: a.email, responseStatus: 'accepted' } : { email: a.email }));
    }
    // 本番を非公開にしていたら、移動も非公開にする（行き先と件名が共有相手に見えないように）
    if (parent.visibility === 'private' || parent.visibility === 'confidential') ev.visibility = 'private';
    return ev;
  }

  // タイムゾーン tz で見た時の日付（YYYY-MM-DD）と時刻（HH:MM）
  function wallParts(date, tz) {
    const f = new Intl.DateTimeFormat('en-CA', {
      ...(tz ? { timeZone: tz } : {}),
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  }

  // タイムゾーン tz の「日付＋時刻」が指す瞬間。ブラウザのタイムゾーンには左右されない
  function zonedTime(dateStr, timeStr, tz) {
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || '');
    const t = /^(\d{2}):(\d{2})$/.exec(timeStr || '');
    if (!d || !t) return null;
    const wall = Date.UTC(+d[1], d[2] - 1, +d[3], +t[1], +t[2]);
    const offsetAt = (ms) => {
      const w = wallParts(new Date(ms), tz);
      const [y, mo, da] = w.date.split('-').map(Number);
      const [hh, mi] = w.time.split(':').map(Number);
      return Date.UTC(y, mo - 1, da, hh, mi) - ms;
    };
    // 夏時間の境目でもずれないよう、求めた瞬間のオフセットで1回測り直す
    let ms = wall - offsetAt(wall);
    ms = wall - offsetAt(ms);
    return new Date(ms);
  }

  // 拡張から本番の予定ごと作る時の、本番の予定の中身。
  // main = { summary, date, start, end, location, locationPlace }（時刻は tz の壁時計。日をまたぐ予定は扱わない）
  function buildMain(main, tz) {
    const s = zonedTime(main.date, main.start, tz);
    // 終了日が別にあれば使う（Googleの編集画面から読んだ時）
    const e = zonedTime(main.endDate || main.date, main.end, tz);
    // field は印を付ける欄（date / start / end）
    if (!/^\d{4}-\d{2}-\d{2}$/.test(main.date || '')) return { error: '本番の日付を入れてください。', field: 'date' };
    if (!s) return { error: '本番の開始時刻を入れてください。', field: 'start' };
    if (!e) return { error: '本番の終了時刻を入れてください。', field: 'end' };
    if (e <= s) return { error: '本番の終了は開始より後の時刻にしてください。', field: 'end' };
    const ev = {
      start: { dateTime: s.toISOString(), ...(tz ? { timeZone: tz } : {}) },
      end: { dateTime: e.toISOString(), ...(tz ? { timeZone: tz } : {}) },
    };
    if (main.summary) ev.summary = main.summary;
    if (main.location) ev.location = locOf(main.location, main.locationPlace);
    return { event: ev };
  }

  // Googleの編集画面の日付欄（例「2026年 12月 12日」）を YYYY-MM-DD に
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  function parseGoogleDate(text) {
    const t = String(text || '');
    const m = /(\d{4})\D+(\d{1,2})\D+(\d{1,2})/.exec(t);
    if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    // 表示言語が英語の時（例「Dec 12, 2026」「12 Dec 2026」）
    const e = /([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/.exec(t) || /(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})/.exec(t);
    if (!e) return '';
    const [mon, day] = /^\d/.test(e[1]) ? [e[2], e[1]] : [e[1], e[2]];
    const mi = MONTHS.indexOf(mon.toLowerCase());
    if (mi < 0) return '';
    return `${e[3]}-${String(mi + 1).padStart(2, '0')}-${day.padStart(2, '0')}`;
  }
  // Googleの編集画面の時刻欄（例「16:30」「午後4:30」「4:30pm」）を HH:MM に
  function parseGoogleTime(text) {
    const s = String(text || '').trim();
    const m = /(\d{1,2}):(\d{2})/.exec(s);
    if (!m) return '';
    let hh = Number(m[1]);
    const pm = /午後|pm/i.test(s);
    const am = /午前|am/i.test(s);
    if (pm && hh < 12) hh += 12;
    if (am && hh === 12) hh = 0;
    if (hh > 23) return '';
    return `${String(hh).padStart(2, '0')}:${m[2]}`;
  }

  // 本番の時刻が変わった時、紐付いた移動の新しい時刻（長さは変えない）
  function shiftedWindow(travel, parent) {
    const dir = travel.extendedProperties?.private?.travelDir;
    const ms = new Date(travel.end.dateTime) - new Date(travel.start.dateTime);
    if (dir === 'before') {
      const end = new Date(parent.start.dateTime);
      return { start: new Date(end.getTime() - ms), end };
    }
    if (dir === 'after') {
      const start = new Date(parent.end.dateTime);
      return { start, end: new Date(start.getTime() + ms) };
    }
    return null;
  }

  // 予定の htmlLink（…?eid=XXXX）から、Googleの編集画面のURLを作る
  // base は今開いている画面のパス（/calendar/u/1/… なら同じアカウントの編集画面に移る）
  function editUrlOf(htmlLink, base = '') {
    try {
      const eid = new URL(htmlLink).searchParams.get('eid');
      const acct = (/^\/calendar(\/[ub]\/\d+)/.exec(base) || [])[1] || '';
      return eid ? `https://calendar.google.com/calendar${acct}/r/eventedit/${eid}` : '';
    } catch {
      return '';
    }
  }

  // 新しく保存された本番を探す時の条件（件名と開始・終了が一致し、この拡張が作った移動ではない）
  function matchesSaved(ev, want) {
    if (ev.status === 'cancelled' || ev.extendedProperties?.private?.travelApp === APP_TAG) return false;
    if ((ev.summary || '').trim() !== (want.summary || '').trim()) return false;
    if (!ev.start?.dateTime || !ev.end?.dateTime) return false;
    return +new Date(ev.start.dateTime) === +new Date(want.start) && +new Date(ev.end.dateTime) === +new Date(want.end);
  }

  // カレンダー画面の data-eventid（base64で「イベントID␣カレンダーID」）を読む
  const CAL_SUFFIX = {
    m: 'gmail.com',
    g: 'group.calendar.google.com',
    i: 'import.calendar.google.com',
    v: 'group.v.calendar.google.com',
  };
  function decodeEventId(raw) {
    if (!raw) return null;
    try {
      let s = String(raw).trim().replace(/-/g, '+').replace(/_/g, '/');
      while (s.length % 4) s += '=';
      const txt = atob(s);
      // 「ID」または「ID␣カレンダー」で、どちらも印字可能なASCIIだけ（解読ゴミを弾く）
      if (!/^[\x21-\x7e]+( [\x21-\x7e]+)?$/.test(txt)) return null;
      const [eventId, cal = ''] = txt.split(' ');
      let calendarId = cal;
      const m = cal.match(/^(.*)@([a-z])$/);
      if (m && CAL_SUFFIX[m[2]]) calendarId = `${m[1]}@${CAL_SUFFIX[m[2]]}`;
      return { eventId, calendarId };
    } catch {
      return null;
    }
  }

  const DEFAULT_SAVED_PLACES = [
    { label: '自宅', address: '', private: true },
    { label: '職場', address: '', private: false },
  ];

  const api = { parseGoogleDate, parseGoogleTime, shiftedWindow, editUrlOf, matchesSaved, TITLE_TOKENS, TITLE_MAX, DEFAULT_SAVED_PLACES, isPrivate, wallParts, zonedTime, buildMain, MODES, DURATIONS, APP_TAG, modeInfo, fmtDur, travelWindow, buildTitle, mapsUrl, buildEvent, decodeEventId };
  root.CalTravel = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
