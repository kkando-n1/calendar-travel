const $ = (id) => document.getElementById(id);
$('redirect').textContent = chrome.identity.getRedirectURL();

const DEFAULT_PLACES = [
  { label: '自宅', address: '', private: true },
  { label: '職場', address: '', private: false },
];

function placeRow(p = { label: '', address: '', private: false }) {
  const row = document.createElement('div');
  row.className = 'prow';
  const label = Object.assign(document.createElement('input'), { value: p.label, placeholder: '名前（例: 自宅）', className: 'pl' });
  const addr = Object.assign(document.createElement('input'), { value: p.address, placeholder: '住所や駅名（空でも可）', className: 'pa' });
  const privWrap = document.createElement('label');
  const priv = Object.assign(document.createElement('input'), { type: 'checkbox', checked: Boolean(p.private), className: 'pp' });
  privWrap.append(priv, ' 非公開');
  const del = Object.assign(document.createElement('button'), { type: 'button', textContent: '削除', className: 'del' });
  del.addEventListener('click', () => row.remove());
  row.append(label, addr, privWrap, del);
  $('places').append(row);
}

// タイトルの書式：差し込みボタンと、行き・帰りの見本
const T = self.CalTravel;
function drawFmtExample() {
  const f = $('titleFormat').value;
  const ex = (direction, from, to) => T.buildTitle({ mode: '電車', from, to, minutes: 30, direction }, f);
  $('fmtEx').textContent = `見本　行き：${ex('before', '本社', '渋谷')}　／　帰り：${ex('after', '渋谷', '自宅')}`;
}
for (const t of T.TITLE_TOKENS) {
  const b = Object.assign(document.createElement('button'), { type: 'button', textContent: t.key, title: t.desc });
  b.addEventListener('click', () => {
    const el = $('titleFormat');
    const at = el.selectionStart ?? el.value.length;
    el.value = el.value.slice(0, at) + t.key + el.value.slice(el.selectionEnd ?? at);
    el.focus();
    el.setSelectionRange(at + t.key.length, at + t.key.length);
    drawFmtExample();
  });
  $('tokens').append(b);
}
$('titleFormat').addEventListener('input', drawFmtExample);

chrome.storage.sync.get(['clientId', 'colorId', 'savedPlaces', 'titleFormat']).then(({ clientId = '', colorId = '8', savedPlaces, titleFormat = '' }) => {
  $('clientId').value = clientId;
  $('titleFormat').value = titleFormat;
  drawFmtExample();
  $('colorId').value = colorId;
  (savedPlaces || DEFAULT_PLACES).forEach(placeRow);
});

$('addPlace').addEventListener('click', () => placeRow());

$('save').addEventListener('click', async () => {
  const clientId = $('clientId').value.trim();
  if (clientId && !/\.apps\.googleusercontent\.com$/.test(clientId)) {
    $('msg').textContent = 'クライアントIDは「…apps.googleusercontent.com」で終わる文字列です。';
    return;
  }
  const savedPlaces = [...document.querySelectorAll('.prow')]
    .map((r) => ({ label: r.querySelector('.pl').value.trim(), address: r.querySelector('.pa').value.trim(), private: r.querySelector('.pp').checked }))
    .filter((p) => p.label);
  // 同じ名前が2つあると、パネルは先の1件を使う。非公開の住所が公開側として扱われないよう、重複は保存しない
  const names = savedPlaces.map((p) => p.label.normalize('NFC'));
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup) {
    $('msg').textContent = `「${dup}」が2つあります。名前を変えるか、片方を削除してください。`;
    return;
  }
  try {
    const titleFormat = $('titleFormat').value.trim().slice(0, T.TITLE_MAX);
    await chrome.storage.sync.set({ clientId, colorId: $('colorId').value, savedPlaces, titleFormat });
    $('msg').textContent = '保存しました。';
  } catch (e) {
    $('msg').textContent = `保存できませんでした：${e.message || e}`;
  }
});

$('test').addEventListener('click', async () => {
  $('msg').textContent = 'ログイン画面を開いています…';
  const r = await chrome.runtime.sendMessage({ type: 'test' });
  $('msg').textContent = r?.ok
    ? `接続できました。カレンダー名：${r.data.calendarName}（タイムゾーン ${r.data.timeZone}）`
    : `接続できませんでした：${r?.error || '応答なし'}`;
});
