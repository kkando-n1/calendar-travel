// node test/travel.test.js で実行
const assert = require('assert');
const T = require('../travel.js');

const parent = {
  id: 'abc123',
  summary: '商談',
  htmlLink: 'https://www.google.com/calendar/event?eid=xxx',
  start: { dateTime: '2026-12-15T14:00:00+09:00', timeZone: 'Asia/Tokyo' },
  end: { dateTime: '2026-12-15T15:00:00+09:00', timeZone: 'Asia/Tokyo' },
};

// 前: 開始の40分前〜開始
let w = T.travelWindow(parent, 'before', 40);
assert.strictEqual(w.start.toISOString(), '2026-12-15T04:20:00.000Z');
assert.strictEqual(w.end.toISOString(), '2026-12-15T05:00:00.000Z');
// 後: 終了〜終了の2時間後
w = T.travelWindow(parent, 'after', 120);
assert.strictEqual(w.start.toISOString(), '2026-12-15T06:00:00.000Z');
assert.strictEqual(w.end.toISOString(), '2026-12-15T08:00:00.000Z');

assert.strictEqual(T.fmtDur(15), '15分');
assert.strictEqual(T.fmtDur(60), '1時間');
assert.strictEqual(T.fmtDur(90), '1時間30分');
assert.strictEqual(T.fmtDur(180), '3時間');

assert.strictEqual(T.buildTitle({ mode: '電車', from: '本社', to: '渋谷' }), '移動：本社 → 渋谷（電車）');
assert.strictEqual(T.buildTitle({ mode: 'タクシー' }), '移動（タクシー）');

const ev = T.buildEvent(parent, { direction: 'before', minutes: 30, mode: '電車', from: '本社', to: '渋谷', memo: '' }, { colorId: '8' });
assert.strictEqual(ev.start.dateTime, '2026-12-15T04:30:00.000Z');
assert.strictEqual(ev.start.timeZone, 'Asia/Tokyo');
assert.deepStrictEqual(ev.extendedProperties.private, { travelFor: 'abc123', travelDir: 'before', travelApp: 'cal-travel' });
assert.strictEqual(ev.colorId, '8');
assert.ok(ev.description.includes('travelmode=transit'));
assert.strictEqual(ev.description, [
  '移動手段: 電車', '出発: 本社', '到着: 渋谷', '所要: 30分', '',
  '行き先の予定: 商談', 'https://www.google.com/calendar/event?eid=xxx',
  '経路: https://www.google.com/maps/dir/?api=1&origin=%E6%9C%AC%E7%A4%BE&destination=%E6%B8%8B%E8%B0%B7&travelmode=transit',
].join('\n'));
const evAfter = T.buildEvent(parent, { direction: 'after', minutes: 15, mode: '徒歩' });
assert.deepStrictEqual(evAfter.reminders, { useDefault: false, overrides: [] });
// 出発地・到着地がない時に空行が残らない
assert.strictEqual(evAfter.description, '移動手段: 徒歩\n所要: 15分\n\n帰り元の予定: 商談\nhttps://www.google.com/calendar/event?eid=xxx');
assert.strictEqual(evAfter.colorId, undefined);

// 登録地点：公開の地点は住所で経路を引き、場所欄にも住所。非公開が混じれば経路リンクも住所も入れない
const office = { label: '職場', address: '東京都渋谷区1-1', private: false };
const home = { label: '自宅', address: '神奈川県横浜市2-2', private: true };
const evPub = T.buildEvent(parent, { direction: 'before', minutes: 30, mode: '電車', from: '職場', to: '渋谷', fromPlace: office });
assert.ok(evPub.description.includes('origin=%E6%9D%B1%E4%BA%AC%E9%83%BD'), '職場の住所で経路を引く');
assert.ok(evPub.description.includes('出発: 職場'), '本文は名前で書く');
const evPriv = T.buildEvent(parent, { direction: 'before', minutes: 30, mode: '電車', from: '自宅', to: '渋谷', fromPlace: home });
assert.ok(!evPriv.description.includes('maps'), '非公開の地点なら経路リンクを入れない');
assert.ok(!evPriv.description.includes('横浜'), '非公開の住所はどこにも書かない');
const evHomeBack = T.buildEvent(parent, { direction: 'after', minutes: 30, mode: '電車', from: '渋谷', to: '自宅', toPlace: home });
assert.ok(!JSON.stringify(evHomeBack).includes('横浜'), '帰りでも住所は残らない');
const evToOffice = T.buildEvent(parent, { direction: 'before', minutes: 30, mode: '電車', from: '自宅', to: '職場', fromPlace: home, toPlace: office });
assert.strictEqual(evToOffice.location, '東京都渋谷区1-1', '公開の地点は場所欄に住所');
assert.ok(!JSON.stringify(evToOffice).includes('横浜'));

// data-eventid の解読（「ID␣カレンダー」をbase64にしたもの）
const b64 = (s) => Buffer.from(s).toString('base64').replace(/=+$/, '');
assert.deepStrictEqual(T.decodeEventId(b64('abc123 someone@example.co.jp')), { eventId: 'abc123', calendarId: 'someone@example.co.jp' });
assert.deepStrictEqual(T.decodeEventId(b64('abc123_20261215T050000Z foo@m')), { eventId: 'abc123_20261215T050000Z', calendarId: 'foo@gmail.com' });
assert.deepStrictEqual(T.decodeEventId(b64('x1 team@g')), { eventId: 'x1', calendarId: 'team@group.calendar.google.com' });
assert.strictEqual(T.decodeEventId(''), null);
assert.strictEqual(T.decodeEventId('!!!'), null);
assert.strictEqual(T.decodeEventId(b64('ID ＝ 全角')), null); // 解読結果にASCII以外が混じれば弾く
assert.strictEqual(T.decodeEventId(b64(' noid@m')), null);

// 本番の予定ごと作る：カレンダーのタイムゾーンで時刻を読む（ブラウザのタイムゾーンに左右されない）
assert.strictEqual(T.zonedTime('2026-12-15', '14:00', 'Asia/Tokyo').toISOString(), '2026-12-15T05:00:00.000Z');
assert.strictEqual(T.zonedTime('2026-07-01', '09:00', 'America/New_York').toISOString(), '2026-07-01T13:00:00.000Z'); // 夏時間
assert.strictEqual(T.zonedTime('2026-01-15', '09:00', 'America/New_York').toISOString(), '2026-01-15T14:00:00.000Z'); // 冬時間
assert.strictEqual(T.zonedTime('', '09:00', 'Asia/Tokyo'), null);
assert.deepStrictEqual(T.wallParts(new Date('2026-12-15T05:00:00Z'), 'Asia/Tokyo'), { date: '2026-12-15', time: '14:00' });
assert.deepStrictEqual(T.wallParts(new Date('2026-12-15T15:30:00Z'), 'Asia/Tokyo'), { date: '2026-12-16', time: '00:30' });

const m1 = T.buildMain({ summary: '商談', date: '2026-12-15', start: '14:00', end: '15:00', location: '渋谷' }, 'Asia/Tokyo');
assert.deepStrictEqual(m1.event, {
  summary: '商談', location: '渋谷',
  start: { dateTime: '2026-12-15T05:00:00.000Z', timeZone: 'Asia/Tokyo' },
  end: { dateTime: '2026-12-15T06:00:00.000Z', timeZone: 'Asia/Tokyo' },
});
assert.match(T.buildMain({ date: '2026-12-15', start: '15:00', end: '15:00' }, 'Asia/Tokyo').error, /終了は開始より後/);
assert.strictEqual(T.buildMain({ date: '', start: '15:00', end: '16:00' }, 'Asia/Tokyo').field, 'date');
assert.strictEqual(T.buildMain({ date: '2026-12-15', start: '', end: '16:00' }, 'Asia/Tokyo').field, 'start');
assert.strictEqual(T.buildMain({ date: '2026-12-15', start: '15:00', end: '14:00' }, 'Asia/Tokyo').field, 'end');
// 本番の場所が登録地点なら、公開は住所・非公開は名前だけ
assert.strictEqual(T.buildMain({ date: '2026-12-15', start: '14:00', end: '15:00', location: '職場', locationPlace: office }, 'Asia/Tokyo').event.location, '東京都渋谷区1-1');
assert.strictEqual(T.buildMain({ date: '2026-12-15', start: '14:00', end: '15:00', location: '自宅', locationPlace: home }, 'Asia/Tokyo').event.location, '自宅');
// 作った本番（APIの応答形）から、移動の時刻が正しく出る
const madeParent = { id: 'p1', summary: '商談', start: m1.event.start, end: m1.event.end };
assert.strictEqual(T.buildEvent(madeParent, { direction: 'before', minutes: 30, mode: '電車' }).start.dateTime, '2026-12-15T04:30:00.000Z');
assert.strictEqual(T.buildEvent(madeParent, { direction: 'after', minutes: 45, mode: '電車' }).end.dateTime, '2026-12-15T06:45:00.000Z');

// タイトルの書式：空なら既定、書式があれば差し込みを置き換える
const fmtItem = { direction: 'before', minutes: 30, mode: '電車', from: '本社', to: '渋谷' };
assert.strictEqual(T.buildTitle(fmtItem, ''), '移動：本社 → 渋谷（電車）');
assert.strictEqual(T.buildTitle(fmtItem, '【移動】{出発}→{到着}'), '【移動】本社→渋谷');
assert.strictEqual(T.buildTitle({ ...fmtItem, direction: 'after', from: '渋谷', to: '' }, '{行き帰り} {出発}→{到着} {手段}{所要}'), '帰り 渋谷→？ 電車30分');
assert.strictEqual(T.buildTitle(fmtItem, '{出発}{不明}'), '本社{不明}', '知らない差し込みはそのまま残す');
assert.strictEqual(T.buildTitle(fmtItem, 'x'.repeat(300)).length, T.TITLE_MAX);
assert.strictEqual(T.buildEvent(parent, fmtItem, { titleFormat: '【移動】{出発}→{到着}' }).summary, '【移動】本社→渋谷');

// Googleの編集画面の読み取り
assert.strictEqual(T.parseGoogleDate('2026年 12月 12日'), '2026-12-12');
assert.strictEqual(T.parseGoogleDate('2026年 1月 5日 (月)'), '2026-01-05');
assert.strictEqual(T.parseGoogleDate(''), '');
assert.strictEqual(T.parseGoogleTime('16:30'), '16:30');
assert.strictEqual(T.parseGoogleTime('午後4:30'), '16:30');
assert.strictEqual(T.parseGoogleTime('午前12:15'), '00:15');
assert.strictEqual(T.parseGoogleTime('4:30pm'), '16:30');
assert.strictEqual(T.parseGoogleTime('9:05'), '09:05');
assert.strictEqual(T.parseGoogleTime('xx'), '');
// 本番が1時間後ろにずれたら、移動も長さを保ったまま付いて動く
const newParent = { start: { dateTime: '2026-12-15T15:00:00+09:00' }, end: { dateTime: '2026-12-15T16:00:00+09:00' } };
const trBefore = { start: { dateTime: '2026-12-15T13:30:00+09:00' }, end: { dateTime: '2026-12-15T14:00:00+09:00' }, extendedProperties: { private: { travelDir: 'before' } } };
const trAfter = { start: { dateTime: '2026-12-15T15:00:00+09:00' }, end: { dateTime: '2026-12-15T15:45:00+09:00' }, extendedProperties: { private: { travelDir: 'after' } } };
assert.strictEqual(T.shiftedWindow(trBefore, newParent).start.toISOString(), '2026-12-15T05:30:00.000Z');
assert.strictEqual(T.shiftedWindow(trAfter, newParent).end.toISOString(), '2026-12-15T07:45:00.000Z');
assert.strictEqual(T.shiftedWindow({ ...trAfter, extendedProperties: {} }, newParent), null);
assert.strictEqual(T.editUrlOf('https://www.google.com/calendar/event?eid=QUJD'), 'https://calendar.google.com/calendar/r/eventedit/QUJD');
assert.strictEqual(T.editUrlOf('https://www.google.com/calendar/event?eid=QUJD', '/calendar/u/1/r/week'), 'https://calendar.google.com/calendar/u/1/r/eventedit/QUJD');
assert.strictEqual(T.parseGoogleDate('Dec 12, 2026'), '2026-12-12');
assert.strictEqual(T.parseGoogleDate('12 Dec 2026'), '2026-12-12');
assert.strictEqual(T.parseGoogleDate('September 3, 2026'), '2026-09-03');
// 本番が非公開なら移動も非公開。本番のカレンダーIDを持つ
const privEv = T.buildEvent({ ...parent, visibility: 'private' }, { direction: 'before', minutes: 30, mode: '電車' }, { parentCal: 'team@group.calendar.google.com' });
assert.strictEqual(privEv.visibility, 'private');
assert.strictEqual(privEv.extendedProperties.private.travelCal, 'team@group.calendar.google.com');
assert.strictEqual(T.buildEvent(parent, { direction: 'before', minutes: 30, mode: '電車' }).visibility, undefined);
assert.strictEqual(T.editUrlOf('x'), '');
// 保存後の本番を探す条件
const want = { summary: 'サロン', start: '2026-12-15T05:00:00.000Z', end: '2026-12-15T06:00:00.000Z' };
const saved = { summary: 'サロン', start: { dateTime: '2026-12-15T14:00:00+09:00' }, end: { dateTime: '2026-12-15T15:00:00+09:00' } };
assert.ok(T.matchesSaved(saved, want));
assert.ok(!T.matchesSaved({ ...saved, summary: '別件' }, want));
assert.ok(!T.matchesSaved({ ...saved, extendedProperties: { private: { travelApp: 'cal-travel' } } }, want));
assert.ok(!T.matchesSaved({ ...saved, status: 'cancelled' }, want));

// ゲストも一緒：本番のゲスト（会議室を除く）を移動にも招待。自分だけなら招待しない
const withG = { ...parent, attendees: [{ email: 'me@example.com', self: true }, { email: 'a@example.com' }, { email: 'room@resource.calendar.google.com', resource: true }] };
const evG = T.buildEvent(withG, { direction: 'before', minutes: 10, mode: '自転車', withGuests: true });
assert.deepStrictEqual(evG.attendees, [{ email: 'me@example.com', responseStatus: 'accepted' }, { email: 'a@example.com' }]);
assert.strictEqual(T.buildEvent(withG, { direction: 'before', minutes: 10, mode: '自転車' }).attendees, undefined);
assert.strictEqual(T.buildEvent({ ...parent, attendees: [{ email: 'me@example.com', self: true }] }, { direction: 'before', minutes: 10, mode: '自転車', withGuests: true }).attendees, undefined, '自分しかいなければ招待しない');
// 一緒に移動する人を選んだ時：選ばれた人と自分だけ。誰も選ばなければ招待しない
const withG2 = { ...withG, attendees: [...withG.attendees, { email: 'B@other.example' }] };
assert.deepStrictEqual(T.buildEvent(withG2, { direction: 'before', minutes: 10, mode: '自転車', withGuests: true, guestEmails: ['b@other.example'] }).attendees,
  [{ email: 'me@example.com', responseStatus: 'accepted' }, { email: 'B@other.example' }], '選んだ人だけ（大文字小文字は区別しない）');
assert.strictEqual(T.buildEvent(withG2, { direction: 'before', minutes: 10, mode: '自転車', withGuests: true, guestEmails: [] }).attendees, undefined, '誰も選ばなければ招待しない');

console.log('all tests passed');
