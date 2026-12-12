// Googleカレンダーの画面に「移動」ボタンと入力パネルを出す
(() => {
  if (window.__calTravelLoaded) return;
  window.__calTravelLoaded = true;

  const T = self.CalTravel;
  // アイコンは Google の Material Symbols と同じ形（絵文字は使わない）
  const ICON_ADD = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>';
  const ICON_DIR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21.71 11.29l-9-9a1 1 0 0 0-1.41 0l-9 9a1 1 0 0 0 0 1.41l9 9a1 1 0 0 0 1.41 0l9-9a1 1 0 0 0 0-1.41zM14 14.5V12h-4v3H8v-4a1 1 0 0 1 1-1h5V7.5l3.5 3.5-3.5 3.5z"/></svg>';
  const ICON_SWAP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.99 11L3 15l3.99 4v-3H14v-2H6.99v-3zM21 9l-3.99-4v3H10v2h7.01v3L21 9z"/></svg>';
  const send = (msg) =>
    chrome.runtime.sendMessage(msg).then((r) => {
      if (!r) throw Object.assign(new Error('拡張機能から応答がありません。ページを再読み込みしてください。'), { code: 'NO_RESPONSE' });
      if (!r.ok) throw Object.assign(new Error(r.error), { code: r.code });
      return r.data;
    });

  // ---------- どの予定が開かれているかを掴む ----------
  let lastClick = { id: null, at: 0 };
  document.addEventListener(
    'click',
    (e) => {
      const el = e.target?.closest?.('[data-eventid]');
      if (el) lastClick = { id: el.getAttribute('data-eventid'), at: Date.now() };
    },
    true
  );

  const dialogIds = new WeakMap();
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  function currentTarget() {
    // 予定の編集ページ（…/r/eventedit/<id>）
    const m = location.pathname.match(/\/eventedit\/([^/?#]+)/);
    if (m) {
      const d = T.decodeEventId(decodeURIComponent(m[1]));
      if (d) return { ...d, raw: m[1], anchor: null };
    }
    // 予定をクリックした時に出る詳細ポップアップ
    const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter(visible).reverse();
    for (const dlg of dialogs) {
      let raw = dlg.getAttribute('data-eventid') || dlg.querySelector('[data-eventid]')?.getAttribute('data-eventid');
      if (!raw) {
        // 直前（2.5秒以内）のクリックが、このダイアログに覚えているクリックより新しければ差し替える
        const cached = dialogIds.get(dlg);
        if (lastClick.id && Date.now() - lastClick.at < 2500 && (!cached || cached.at < lastClick.at)) {
          dialogIds.set(dlg, { id: lastClick.id, at: lastClick.at });
        }
        raw = dialogIds.get(dlg)?.id;
      }
      // Googleの小さな作成画面（「予定・タスク・不在…」の切り替えがある）は、まだ保存していない予定。
      // 仮の番号が付いているが、APIでは引けないので「既にある予定」として扱わない
      if (dlg.querySelector('#tabEvent')) return { quick: true, anchor: dlg };
      const d = T.decodeEventId(raw);
      if (d) return { ...d, raw, anchor: dlg };
    }
    return null;
  }

  // ---------- 画面に差し込む土台（Shadow DOMでカレンダーの見た目と干渉させない） ----------
  const host = document.createElement('div');
  host.id = 'cal-travel-host';
  document.documentElement.appendChild(host);
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${CSS()}</style><button class="fab" hidden aria-label="この予定に移動を追加"></button><div class="overlay" role="dialog" aria-modal="true" aria-label="移動時間を追加" hidden></div><div class="toast" role="status" hidden></div>`;
  const fab = root.querySelector('.fab');
  const overlay = root.querySelector('.overlay');
  let target = null;
  // 送信中は閉じない（閉じると、裏で作られた予定が見えないまま、押し直しで二重に作れてしまう）
  let busy = false;
  // パネルを開くたびに進める番号。閉じた後や開き直した後に返ってきた古い応答を捨てるために使う
  let panelSeq = 0;

  // パネルを開いている間は、フォーカスがどこにあってもキーをカレンダー本体のショートカットに渡さない。
  // （伝わりを止めても、入力欄への文字入力そのものは妨げない）
  const focusables = () =>
    [...overlay.querySelectorAll('button, input, [tabindex="-1"].panel')].filter((el) => !el.disabled && el.offsetParent !== null);
  for (const type of ['keydown', 'keypress', 'keyup']) {
    window.addEventListener(type, (e) => {
      if (overlay.hidden) return;
      e.stopImmediatePropagation();
      if (type !== 'keydown') return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closePanel(); // 送信中は closePanel 側で止まる
      } else if (e.key === 'Tab') {
        // フォーカスをパネルの中に閉じ込める
        const list = focusables().filter((el) => el.tagName !== 'DIV');
        if (!list.length) return e.preventDefault();
        const i = list.indexOf(root.activeElement);
        const next = e.shiftKey ? (i <= 0 ? list.length - 1 : i - 1) : (i < 0 || i === list.length - 1 ? 0 : i + 1);
        e.preventDefault();
        list[next].focus();
      }
    }, true);
  }

  function placeFab() {
    if (!overlay.hidden) return;
    if (isEditPage()) {
      fab.hidden = true;
      ensureEditBox();
      return;
    }
    removeEditBox();
    flushSave();
    target = currentTarget();
    // 新規の入口は、日・週・月などの表示画面で、Google 側のダイアログを開いていない時だけ出す
    // （設定画面・編集ページ・予定作成の画面などに重ねない）
    if (!target) {
      const onView = document.documentElement.dataset.calTravelTest === 'view' || /^\/calendar(\/[ub]\/\d+)?\/r(\/(day|week|month|year|agenda|customday|customweek|custom)(\/.*)?)?\/?$/.test(location.pathname);
      const googleDialog = [...document.querySelectorAll('[role="dialog"]')].some(visible);
      if (!onView || googleDialog) {
        fab.hidden = true;
        return;
      }
    }
    // 小さな作成画面では、画面の外のボタンを押すと Google が画面を閉じて入力が消えるので、
    // 「移動も設定」は作成画面の中（「その他のオプション」の隣）に置く
    if (target?.quick) {
      fab.hidden = true;
      ensureQuickButton(target.anchor);
      return;
    }
    fab.hidden = false;
    // 予定を選んでいない時は、本番の予定ごと作る入口にする
    const label = target?.quick ? '移動も設定' : target ? '移動を追加' : '予定と移動を作成';
    if (fab.textContent !== label) {
      fab.innerHTML = `${target ? ICON_DIR : ICON_ADD}<span>${label}</span>`;
      fab.setAttribute('aria-label', target?.quick ? '入力中の予定をGoogleの編集画面で開き、移動も設定する' : target ? 'この予定に移動時間を追加' : 'Googleの編集画面で、本番の予定と移動をまとめて作る');
    }
    if (!target) {
      fab.style.cssText = 'bottom:24px;right:80px;';
    } else if (target.anchor) {
      const r = target.anchor.getBoundingClientRect();
      const w = fab.offsetWidth || 90;
      const top = r.top - 44 >= 8 ? r.top - 44 : r.bottom + 8;
      fab.style.cssText = `top:${Math.round(top)}px;left:${Math.round(Math.max(8, r.right - w))}px;`;
    } else {
      fab.style.cssText = 'bottom:24px;right:24px;';
    }
  }
  setInterval(placeFab, 400);
  fab.addEventListener('click', (e) => {
    e.stopPropagation();
    if (target?.quick) openQuickInEditor(target.anchor);
    else if (target) openPanel(target);
    else openNew();
  });

  // ---------- Googleの編集画面に差し込む「移動」の枠 ----------
  // 本番の予定はGoogleの画面のまま編集する（ゲスト・Meet・通知・公開設定など全部）。
  // ここでは移動の内容を決めるだけで、登録はGoogleの「保存」の後に background が行う
  const isEditPage = () => /\/eventedit(\/|$)/.test(location.pathname);
  let editBox = null;
  let edit = null; // { path, target, parent, linked, tz, pending, pendingSt, shift, isTravel }

  function removeEditBox() {
    editBox?.remove();
    editBox = null;
    edit = null;
  }

  // Googleの編集画面の欄を読む（ID は Google 側の固定ID。2026-12-12 に実画面で確認）
  function readGoogleForm() {
    const v = (id) => document.getElementById(id)?.value || '';
    const timeShown = Boolean(document.getElementById('xStTiIn')?.offsetParent);
    return {
      allDay: !timeShown,
      summary: v('xTiIn').trim(),
      date: T.parseGoogleDate(v('xStDaIn')),
      endDate: T.parseGoogleDate(v('xEnDaIn')),
      start: T.parseGoogleTime(v('xStTiIn')),
      end: T.parseGoogleTime(v('xEnTiIn')),
      location: (document.querySelector('input[aria-label="場所を追加"]')?.value || '').trim(),
    };
  }

  // Googleの編集画面のゲスト一覧（#xGstLst の中の data-email。名前は aria-label の先頭。2026-12-12 に実画面で確認）
  // 自分は候補に出さない（移動の予定には常に入る）。自分は API の self と、右上のアカウント表示で見分ける
  function readGoogleGuests(state) {
    const me = new Set((state?.parent?.attendees || []).filter((a) => a.self).map((a) => a.email.toLowerCase()));
    const acct = /\(([^()\s]+@[^()\s]+)\)/.exec(document.querySelector('#gb [aria-label*="@"]')?.getAttribute('aria-label') || '');
    if (acct) me.add(acct[1].toLowerCase());
    const seen = new Set();
    const out = [];
    for (const el of document.querySelectorAll('#xGstLst [role="treeitem"][data-email]')) {
      const email = el.getAttribute('data-email') || '';
      const key = email.toLowerCase();
      if (!email.includes('@') || seen.has(key) || me.has(key) || /@resource\.calendar\.google\.com$/i.test(email)) continue;
      seen.add(key);
      const name = (el.getAttribute('aria-label') || '').split(',')[0].trim();
      out.push({ email, name: name && name !== email ? name : '' });
    }
    return out;
  }

  function ensureEditBox() {
    const anchorEl = document.getElementById('xGstCan');
    if (!anchorEl) return;
    if (editBox?.isConnected && edit?.path === location.pathname) return;
    removeEditBox();
    const m = location.pathname.match(/\/eventedit\/([^/?#]+)/);
    edit = { path: location.pathname, target: m ? T.decodeEventId(decodeURIComponent(m[1])) : null, parent: null, linked: [], tz: undefined, pending: null, pendingSt: null, shift: true, isTravel: false, queued: false };
    editBox = document.createElement('div');
    editBox.id = 'cal-travel-edit';
    anchorEl.after(editBox);
    const r = editBox.attachShadow({ mode: 'open' });
    r.innerHTML = `<style>${EDIT_CSS}</style><div class="box"><div class="h">移動</div><div class="lines">読み込み中…</div>
      <label class="shift" hidden><input type="checkbox" checked> 本番の時刻を変えたら、紐付いた移動も動かす</label>
      <button class="set" type="button">移動を設定する</button>
      <div class="note">ここで決めた移動は、Googleの「保存」で予定が保存された後に登録されます。</div></div>`;
    r.querySelector('.set').addEventListener('click', openDeferred);
    // Googleの編集画面はクリックの既定動作を取り消すので、チェックの切り替えは自分で行う
    r.querySelector('.shift').addEventListener('click', (e) => {
      e.preventDefault();
      edit.shift = !edit.shift;
      // 取り消されたクリックの後はブラウザがチェックを元に戻すので、その後で合わせる
      setTimeout(() => { r.querySelector('.shift input').checked = edit.shift; });
    });
    loadEditBox(edit);
  }

  async function loadEditBox(state) {
    try {
      state.tz = (await send({ type: 'calendarTz' })).timeZone || undefined;
      if (state.target) {
        const ev = await send({ type: 'getEvent', calendarId: state.target.calendarId, eventId: state.target.eventId }).catch((e) => {
          if (e.code === 'HTTP_404') return null; // 小さな作成画面から来た、まだ保存していない予定
          throw e;
        });
        if (!ev) {
          state.target = null;
          throw Object.assign(new Error(''), { quiet: true });
        }
        const tp = ev.extendedProperties?.private;
        if (tp?.travelApp === T.APP_TAG) {
          state.isTravel = true;
          const main = await send({ type: 'getEvent', calendarId: tp.travelCal || 'primary', eventId: tp.travelFor }).catch(() => null);
          state.parentEditUrl = main?.htmlLink ? T.editUrlOf(main.htmlLink, location.pathname) : '';
        }
        state.parent = ev;
        if (!state.isTravel) state.linked = (await send({ type: 'listLinked', eventId: ev.id })).items;
      }
    } catch (e) {
      if (!e.quiet) state.error = e.message;
    }
    if (edit !== state) return;
    drawEditBox();
    // 小さな作成画面の「移動も設定」から来た時は、移動のパネルを自動で開く（本番は入力済み。30秒以内の目印だけ）
    const at = Number(sessionStorage.getItem(AUTO_KEY) || 0);
    if (at && Date.now() - at < 30000 && !state.isTravel) {
      sessionStorage.removeItem(AUTO_KEY);
      setTimeout(() => { if (edit === state && overlay.hidden) openDeferred(); }, 600);
    }
  }

  function drawEditBox() {
    const r = editBox?.shadowRoot;
    if (!r) return;
    const lines = r.querySelector('.lines');
    const hmTz = (d) => d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', ...(edit.tz ? { timeZone: edit.tz } : {}) });
    const rows = [];
    if (edit.error) rows.push(h('div', { class: 'err' }, edit.error));
    if (edit.isTravel) {
      rows.push(h('div', {}, 'これは移動の予定です。行き帰りの変更は、本番の予定の編集画面でまとめて行えます。'));
      if (edit.parentEditUrl) rows.push(h('div', {}, h('a', { href: edit.parentEditUrl, class: 'lnk' }, '本番の予定を編集')));
    }
    for (const ev of edit.linked) rows.push(h('div', {}, `紐付いた移動：${hmTz(new Date(ev.start.dateTime))}〜${hmTz(new Date(ev.end.dateTime))}　${ev.summary}`));
    if (edit.pending?.length) {
      for (const it of edit.pending) {
        const who = it.withGuests && it.guestEmails?.length ? `　ゲスト${it.guestEmails.length}人も招待` : '';
        rows.push(h('div', { class: 'pend' }, `保存すると登録：${it.direction === 'before' ? '行き' : '帰り'}　${T.fmtDur(it.minutes)}　${T.buildTitle(it, titleFormat)}${who}`));
      }
    } else if (!edit.linked.length && !edit.isTravel && !edit.error) {
      rows.push(h('div', { class: 'muted' }, 'まだ移動は付いていません。'));
    }
    lines.replaceChildren(...rows);
    r.querySelector('.shift').hidden = !edit.linked.length;
    r.querySelector('.set').hidden = edit.isTravel;
    r.querySelector('.set').textContent = edit.pending?.length ? '移動の設定を変える' : edit.linked.length ? '移動を追加する' : '移動を設定する';
  }

  async function openDeferred() {
    const state = edit;
    const f = readGoogleForm();
    showLoading('読み込み中…');
    const seq = panelSeq;
    let store;
    try {
      store = await chrome.storage.sync.get(['prefs', 'places', 'savedPlaces', 'titleFormat']);
      if (!state.tz) state.tz = (await send({ type: 'calendarTz' })).timeZone || undefined;
    } catch (e) {
      if (seq === panelSeq) showError(e);
      return;
    }
    if (seq !== panelSeq) return;
    viewTz = state.tz;
    titleFormat = store.titleFormat || '';
    if (f.allDay) return showError(new Error('終日の予定には移動を付けられません。'));
    const built = T.buildMain(f, viewTz);
    if (built.error) return showError(new Error(built.error));
    // 画面に入っている（まだ保存していない）日時で、移動の時刻を見せる
    const parentLike = { ...built.event, summary: f.summary, location: f.location, id: state.parent?.id };
    renderForm(parentLike, state.parent ? state.linked : [], store.prefs || {}, store.places || [], store.savedPlaces || T.DEFAULT_SAVED_PLACES, {
      deferred: true,
      guests: readGoogleGuests(state),
      initial: state.pendingSt && (() => {
        const st = structuredClone(state.pendingSt);
        if (st.before.to === (state.decidedLoc || '')) st.before.to = f.location;
        if (st.after.from === (state.decidedLoc || '')) st.after.from = f.location;
        return st;
      })(),
      onDecide: (items, st) => {
        state.decidedLoc = f.location; // 決めた時点の本番の場所（保存時に場所が変わっていたら入れ直すため）
        state.pending = items;
        state.pendingSt = st;
        if (edit === state) drawEditBox();
      },
    });
  }

  // Googleの「保存」（ボタンか ⌘/Ctrl+S）を押した時に、決めた内容を控える（保存そのものは止めない）。
  // 送るのは編集画面が閉じた後の1回だけ。招待メールや繰り返し予定の確認が出ている間は待ち、
  // 保存を押し直したら控えを新しい内容に置き換える（二重に送らない）
  // 編集画面のパスごとに控える（別の編集画面の控えを上書きしない）
  const pendingSaves = new Map();
  document.addEventListener('click', (e) => {
    if (isEditPage() && e.target?.closest?.('#xSaveBu')) noteSave();
  }, true);
  window.addEventListener('keydown', (e) => {
    if (isEditPage() && (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 's') noteSave();
  }, true);
  function flushSave() {
    for (const [path, msg] of pendingSaves) {
      if (location.pathname === path) continue;
      pendingSaves.delete(path);
      send(msg).catch(() => {});
    }
  }
  function noteSave() {
    if (!edit) return;
    const needShift = Boolean(edit.target && edit.shift && edit.linked.length);
    // 紐付いた移動があれば、公開設定を合わせるために必ず送る
    if (!edit.pending?.length && !edit.linked.length) return;
    const f = readGoogleForm();
    const built = T.buildMain(f, edit.tz);
    if (!edit.target && built.error) return; // 新しい予定で日時が読めなければ、探しようがないので何もしない
    // 決めた後にGoogleの画面で本番の場所を変えていたら、本番の場所のままだった欄（行きの到着地・帰りの出発地）を入れ直す
    const items = (edit.pending || []).map((it) => {
      const key = it.direction === 'before' ? 'to' : 'from';
      if (f.location === (edit.decidedLoc || '') || it[key] !== (edit.decidedLoc || '')) return it;
      return { ...it, [key]: f.location, [`${key}Place`]: undefined };
    });
    const timesUnchanged = Boolean(edit.parent?.start?.dateTime && built.event &&
      +new Date(built.event.start.dateTime) === +new Date(edit.parent.start.dateTime) &&
      +new Date(built.event.end.dateTime) === +new Date(edit.parent.end.dateTime));
    const prev = pendingSaves.get(edit.path);
    pendingSaves.set(edit.path, {
      type: 'queueAfterSave',
      key: edit.path,
      timesUnchanged,
      eventId: edit.target?.eventId,
      calendarId: edit.target?.calendarId,
      shift: needShift,
      items,
      match: built.event ? { summary: f.summary, start: built.event.start.dateTime, end: built.event.end.dateTime } : null,
      // 確認ダイアログの後に押し直した時も、最初に押した時刻を基準にする
      clickedAt: prev?.clickedAt || Date.now(),
    });
  }

  // カレンダーの画面でドラッグ・クリック・キー操作をしたら、少し後に「本番が動いていないか」を確かめてもらう。
  // Googleの保存が終わるのを待つため2.5秒後に1回、遅れた時のために8秒後にもう1回（どちらも操作が止まってから）
  let syncTimers = [];
  function kickSync() {
    for (const t of syncTimers) clearTimeout(t);
    syncTimers = [2500, 8000].map((ms) => setTimeout(() => send({ type: 'syncNow' }).catch(() => {}), ms));
  }
  for (const type of ['pointerup', 'keyup']) {
    document.addEventListener(type, (e) => {
      if (!overlay.hidden || e.composedPath().includes(host)) return; // 拡張のパネルの中の操作は対象外
      kickSync();
    }, true);
  }

  // 保存後の結果を、表示画面の下に数秒出す
  const toast = root.querySelector('.toast');
  let toastTimer = 0;
  chrome.storage.onChanged.addListener((changes, area) => {
    const r = area === 'local' && changes.travelResult?.newValue;
    if (!r) return;
    toast.textContent = r.message;
    toast.classList.toggle('ng', !r.ok);
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, r.ok ? 6000 : 15000);
  });
  toast.addEventListener('click', () => { toast.hidden = true; });

  // 編集画面の右の列（「ゲストの権限」など）と同じ見た目にする
  const EDIT_CSS = `
:host{all:initial;display:block;margin:20px 0 8px}
*{box-sizing:border-box;font-family:"Google Sans","Google Sans Text",Roboto,"Noto Sans JP","Hiragino Sans",sans-serif}
[hidden]{display:none!important}
.box{padding:0 16px;font-size:14px;line-height:20px;color:#1f1f1f}
.h{font-size:14px;font-weight:500;color:#1f1f1f;margin-bottom:8px}
.lines div{padding:4px 0;color:#444746}
.lines .pend{color:#1f1f1f}
.muted{color:#444746}
.err{color:#b3261e}
.shift{display:flex;gap:12px;align-items:center;margin:8px 0 4px;color:#1f1f1f}
.shift input{width:18px;height:18px;margin:0 3px;accent-color:#0b57d0}
.set{margin-top:8px;height:40px;padding:0 24px;border:none;border-radius:20px;background:#0b57d0;color:#fff;font-weight:500;font-size:14px;cursor:pointer}
.set:hover{background:#0a4fc0;box-shadow:0 1px 2px rgba(0,0,0,.3),0 1px 3px 1px rgba(0,0,0,.15)}
.lnk{color:#0b57d0;font-weight:500;text-decoration:none}
.lnk:hover{text-decoration:underline}
.note{margin-top:8px;color:#444746;font-size:12px;line-height:16px}
`;

  // ---------- 入力パネル ----------
  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null) el.append(k.nodeType ? k : String(k));
    return el;
  };
  let viewTz;
  // 設定画面で決めた、移動予定のタイトルの書式（プレビューにも同じ書式を使う）
  let titleFormat = '';
  const hm = (d) => d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', ...(viewTz ? { timeZone: viewTz } : {}) });

  function showLoading(text) {
    panelSeq++;
    overlay.hidden = false;
    fab.hidden = true;
    overlay.replaceChildren(h('div', { class: 'panel', tabindex: '-1' }, h('div', { class: 'loading' }, text)));
    overlay.querySelector('.panel').focus();
    overlay.onclick = (e) => e.target === overlay && closePanel();
  }

  // 本番の予定ごと作る（予定を選んでいない時の入口）
  // 編集画面を開いた後に、移動のパネルを自動で開くための目印（同じタブの中だけで使う）
  const AUTO_KEY = 'calTravelAutoOpen';

  const findMore = (dlg) => [...dlg.querySelectorAll('button, [role="button"]')].find((b) => /その他のオプション|More options/.test(b.innerText || b.getAttribute('aria-label') || ''));
  function ensureQuickButton(dlg) {
    if (dlg.querySelector('#cal-travel-quick')) return;
    const more = findMore(dlg);
    if (!more) return;
    const b = document.createElement('button');
    b.id = 'cal-travel-quick';
    b.type = 'button';
    b.textContent = '移動も設定';
    b.title = '入力した内容のままGoogleの編集画面を開き、移動も設定します';
    b.style.cssText = 'height:36px;padding:0 12px;margin-right:8px;border:none;border-radius:18px;background:none;color:#0b57d0;font:500 14px/36px "Google Sans",Roboto,"Noto Sans JP",sans-serif;cursor:pointer';
    b.addEventListener('mouseenter', () => { b.style.background = '#0b57d014'; });
    b.addEventListener('mouseleave', () => { b.style.background = 'none'; });
    b.addEventListener('click', () => openQuickInEditor(dlg));
    more.parentElement.insertBefore(b, more);
  }

  // 小さな作成画面で入れた内容を残したまま、Googleの「その他のオプション」で編集画面に移り、移動のパネルを開く
  function openQuickInEditor(dlg) {
    const more = findMore(dlg);
    if (!more) return showError(new Error('Googleの「その他のオプション」が見つかりませんでした。予定を保存してから「移動を追加」を使ってください。'));
    sessionStorage.setItem(AUTO_KEY, String(Date.now()));
    more.click();
  }

  // 「予定と移動を作成」：Googleの新規作成の編集画面を開く。移動のパネルはここでは開かない
  // （先に本番の予定を入れてもらい、右の列の「移動を設定する」から開く。2026-12-12 神門の希望）
  function openNew() {
    if (document.documentElement.dataset.calTravelTest) return openNewPanel(); // テストページでは自前のパネル
    const acct = (/^\/calendar(\/[ub]\/\d+)/.exec(location.pathname) || [])[1] || '';
    location.href = `https://calendar.google.com/calendar${acct}/r/eventedit`;
  }

  // 自前の作成パネル（今は入口から使わないが、テストページと互換のため残す）
  async function openNewPanel() {
    showLoading('読み込み中…');
    const seq = panelSeq;
    let info, store;
    try {
      [info, store] = await Promise.all([
        send({ type: 'calendarTz' }),
        chrome.storage.sync.get(['prefs', 'places', 'savedPlaces', 'titleFormat']),
      ]);
    } catch (e) {
      if (seq === panelSeq) showError(e);
      return;
    }
    if (seq !== panelSeq) return; // 読み込み中に閉じた・開き直した
    titleFormat = store.titleFormat || '';
    viewTz = info.timeZone || undefined;
    renderForm(null, [], store.prefs || {}, store.places || [], store.savedPlaces || T.DEFAULT_SAVED_PLACES);
  }

  async function openPanel(tgt) {
    showLoading('予定を読み込み中…');
    const seq = panelSeq;

    let parent, linked, store, parentCal = tgt.calendarId;
    try {
      [parent, store] = await Promise.all([
        send({ type: 'getEvent', calendarId: tgt.calendarId, eventId: tgt.eventId }),
        chrome.storage.sync.get(['prefs', 'places', 'savedPlaces', 'titleFormat']),
      ]);
      titleFormat = store.titleFormat || '';
      const tp = parent.extendedProperties?.private;
      if (tp?.travelApp === T.APP_TAG && tp.travelFor) {
        parentCal = tp.travelCal || 'primary';
        parent = await send({ type: 'getEvent', calendarId: parentCal, eventId: tp.travelFor });
      }
      if (!parent.start?.dateTime) throw new Error('終日の予定には移動を付けられません。');
      const res = await send({ type: 'listLinked', eventId: parent.id }).catch(() => null);
      linked = res ? res.items : null;
      if (seq !== panelSeq) return;
      viewTz = res?.timeZone || undefined;
    } catch (e) {
      if (seq === panelSeq) showError(e);
      return;
    }
    if (seq !== panelSeq) return;
    // 移動の予定から開いた時は、移動が持っている本番のカレンダー（travelCal）を使う
    renderForm(parent, linked, store.prefs || {}, store.places || [], store.savedPlaces || T.DEFAULT_SAVED_PLACES, { parentCal });
  }

  function closePanel() {
    if (busy) return;
    panelSeq++;
    overlay.hidden = true;
    overlay.replaceChildren();
    viewTz = undefined;
  }

  function showError(e) {
    const needSetup = e.code === 'NO_CLIENT_ID';
    overlay.replaceChildren(
      h(
        'div',
        { class: 'panel' },
        h('div', { class: 'title' }, needSetup ? '最初の設定がまだです' : 'うまく読み込めませんでした'),
        h('p', { class: 'err' }, e.message),
        h(
          'div',
          { class: 'actions' },
          needSetup && h('button', { class: 'primary', onclick: () => send({ type: 'openOptions' }).catch(() => {}) }, '設定を開く'),
          h('button', { onclick: closePanel }, '閉じる')
        )
      )
    );
    overlay.querySelector('.actions button')?.focus();
  }

  // opts.deferred: Googleの編集画面から開いた時。ここでは登録せず、決めた内容を opts.onDecide に渡す
  // （登録はGoogleの「保存」の後）。opts.initial は前に決めた内容
  function renderForm(parent, linked, prefs, places, savedPlaces, opts = {}) {
    const findSaved = (label) => savedPlaces.find((p) => p.label === label);
    // parent が null なら、本番の予定もこのパネルで作る（作れた時点で parent が入る）
    const isNew = !parent;
    const loc = parent?.location || '';
    const st = {
      dir: prefs.dir || 'both',
      before: { minutes: prefs.before?.minutes || 30, mode: prefs.before?.mode || '電車', from: prefs.before?.from || '', to: loc },
      // 帰りは行きの逆（時間・手段は同じ、出発と到着を入れ替え）
      after: { minutes: prefs.before?.minutes || 30, mode: prefs.before?.mode || '電車', from: loc, to: prefs.before?.from || '' },
      memo: '',
      withGuests: Boolean(prefs.withGuests),
    };
    if (opts.initial) Object.assign(st, structuredClone(opts.initial));
    // 本番の予定の入力（新規の時だけ使う）。初期値は次の正時から1時間
    const nextHour = new Date(Math.ceil((Date.now() + 1) / 3600000) * 3600000);
    const w0 = T.wallParts(nextHour, viewTz);
    const w1 = T.wallParts(new Date(nextHour.getTime() + 3600000), viewTz);
    const mn = { summary: '', date: w0.date, start: w0.time, end: w1.date === w0.date ? w1.time : '23:55', location: '' };
    const mainInput = () => ({ ...mn, locationPlace: findSaved(mn.location) });
    const parentLike = () => parent || T.buildMain(mainInput(), viewTz).event || null;

    const datalist = h('datalist', { id: 'ct-places' }, places.map((p) => h('option', { value: p })));
    const previews = {};
    const sections = {};
    const inputs = {};
    // 帰りは、このパネルで帰りの欄を触るまで行きの逆に連動する（前回の保存値があっても同じ）。
    // 出発↔到着を入れ替え、時間と手段は行きと同じ。欄ごとに「触ったか」を持つ
    const afterTouched = { from: false, to: false, minutes: false, mode: false };
    // 行きの到着地は、手で触るまで本番の場所に合わせる（新規の時）
    let beforeToTouched = false;
    if (opts.initial) {
      const want = { from: st.before.to, to: st.before.from, minutes: st.before.minutes, mode: st.before.mode };
      for (const k of Object.keys(afterTouched)) afterTouched[k] = st.after[k] !== want[k];
    }
    const ctl = {};
    function mirror() {
      const want = { from: st.before.to, to: st.before.from, minutes: st.before.minutes, mode: st.before.mode };
      for (const k of Object.keys(want)) {
        if (afterTouched[k] || st.after[k] === want[k]) continue;
        st.after[k] = want[k];
        ctl.after?.set(k, want[k]);
      }
    }
    // 利用者が欄を変えた時の入口（行きなら帰りへ連動、帰りならその欄を「触った」にする）
    function changed(dir, key, value) {
      st[dir][key] = value;
      if (dir === 'after') afterTouched[key] = true;
      if (dir === 'before' && key === 'to') beforeToTouched = true;
      if (dir === 'before') mirror();
      update();
    }

    function chips(values, current, label, onPick) {
      const wrap = h('div', { class: 'chips' });
      const draw = (cur) => {
        wrap.replaceChildren(
          ...values.map((v) =>
            h('button', { class: `chip${String(v) === String(cur) ? ' on' : ''}`, type: 'button', onclick: () => { onPick(v); draw(v); } }, label(v))
          )
        );
      };
      draw(current);
      wrap.redraw = draw;
      return wrap;
    }

    function section(dir) {
      const s = st[dir];
      const custom = h('input', {
        class: 'num', type: 'number', min: 5, max: 720, step: 5, value: s.minutes,
        'aria-label': `${dir === 'before' ? '行き' : '帰り'}の所要時間（分）`,
        oninput: (e) => {
          const raw = e.target.value.trim();
          const v = Number(raw);
          const m = raw && Number.isFinite(v) && v >= 5 && v <= 720 ? Math.round(v / 5) * 5 : null;
          durChips.redraw(m);
          changed(dir, 'minutes', m);
        },
        onchange: (e) => { if (s.minutes) e.target.value = s.minutes; },
      });
      const durChips = chips(T.DURATIONS, s.minutes, T.fmtDur, (v) => { custom.value = v; changed(dir, 'minutes', v); });
      const modeChips = chips(T.MODES.map((m) => m.key), s.mode, (k) => k, (v) => changed(dir, 'mode', v));
      const place = (key, ph) =>
        h('input', { class: 'place', list: 'ct-places', placeholder: ph, 'aria-label': ph, value: s[key], oninput: (e) => changed(dir, key, e.target.value.trim()) });
      const fromIn = place('from', '出発地（例: 自宅、本社）');
      const toIn = place('to', '到着地');
      inputs[dir] = { from: fromIn, to: toIn };
      // 連動で値を入れる時に、画面の部品も合わせる
      ctl[dir] = {
        set(k, v) {
          if (k === 'from') fromIn.value = v;
          else if (k === 'to') toIn.value = v;
          else if (k === 'minutes') { durChips.redraw(v); custom.value = v ?? ''; }
          else if (k === 'mode') modeChips.redraw(v);
        },
      };
      // 登録地点のボタンは、最後に触った欄へ入れる。まだ触っていなければ、予定の場所ではない側（行き＝出発地、帰り＝到着地）
      let lastField = dir === 'before' ? 'from' : 'to';
      fromIn.addEventListener('focus', () => { lastField = 'from'; });
      toIn.addEventListener('focus', () => { lastField = 'to'; });
      const savedRow = h('div', { class: 'chips saved' },
        savedPlaces.filter((p) => p.label).map((p) =>
          h('button', { class: 'chip', type: 'button', title: p.address || '住所未登録（名前だけ入ります）', onclick: () => {
            (lastField === 'from' ? fromIn : toIn).value = p.label;
            changed(dir, lastField, p.label);
          } }, p.label)),
        h('button', { class: 'chip ghost', type: 'button', onclick: () => send({ type: 'openOptions' }).catch(() => {}) }, '場所を登録'));
      const swap = h('button', { class: 'swap', type: 'button', title: '出発地と到着地を入れ替え', onclick: () => {
        const [f, t] = [s.to, s.from];
        fromIn.value = f; toIn.value = t;
        s.from = f;
        changed(dir, 'to', t);
        if (dir === 'after') afterTouched.from = true;
      }, 'aria-label': '出発地と到着地を入れ替え' });
      swap.innerHTML = ICON_SWAP;
      previews[dir] = h('div', { class: 'preview' });
      sections[dir] = h(
        'section',
        { class: 'sec' },
        h('div', { class: 'sec-h' }, dir === 'before' ? '行き（予定の前）' : '帰り（予定の後）'),
        h('div', { class: 'row' }, h('span', { class: 'lb' }, '時間'), h('div', { class: 'grow' }, durChips, h('label', { class: 'custom' }, 'その他 ', custom, ' 分'))),
        h('div', { class: 'row' }, h('span', { class: 'lb' }, '手段'), modeChips),
        h('div', { class: 'row' }, h('span', { class: 'lb' }, '経路'), h('div', { class: 'grow' }, h('div', { class: 'route' }, fromIn, swap, toIn), savedRow)),
        previews[dir]
      );
      return sections[dir];
    }

    function mainChanged(key, value) {
      mn[key] = value;
      if (key === 'location') {
        if (!beforeToTouched) { st.before.to = value; inputs.before.to.value = value; mirror(); }
      }
      update();
    }
    let mainBox = null;
    let titleIn = null;
    let mainErr = null;
    let mainFields = null;
    if (isNew) {
      titleIn = h('input', { class: 'place', placeholder: '件名（例: 〇〇社と商談）', 'aria-label': '本番の予定の件名', oninput: (e) => mainChanged('summary', e.target.value.trim()) });
      const dateIn = h('input', { class: 'place dt', type: 'date', value: mn.date, 'aria-label': '日付', oninput: (e) => mainChanged('date', e.target.value) });
      const startIn = h('input', { class: 'place dt', type: 'time', step: 300, value: mn.start, 'aria-label': '開始', oninput: (e) => mainChanged('start', e.target.value) });
      const endIn = h('input', { class: 'place dt', type: 'time', step: 300, value: mn.end, 'aria-label': '終了', oninput: (e) => mainChanged('end', e.target.value) });
      const locIn = h('input', { class: 'place', list: 'ct-places', placeholder: '場所（例: 渋谷スクランブルスクエア）', 'aria-label': '本番の場所', oninput: (e) => mainChanged('location', e.target.value.trim()) });
      const locSaved = h('div', { class: 'chips saved' },
        savedPlaces.filter((p) => p.label).map((p) =>
          h('button', { class: 'chip', type: 'button', onclick: () => { locIn.value = p.label; mainChanged('location', p.label); } }, p.label)));
      mainErr = h('div', { class: 'err field-err' });
      mainFields = { date: dateIn, start: startIn, end: endIn };
      mainBox = h('section', { class: 'sec main' },
        h('div', { class: 'sec-h' }, '本番の予定'),
        h('div', { class: 'row' }, h('span', { class: 'lb' }, '件名'), titleIn),
        h('div', { class: 'row' }, h('span', { class: 'lb' }, '日時'), h('div', { class: 'grow' },
          h('div', { class: 'when' }, dateIn, startIn, h('span', {}, '〜'), endIn),
          h('div', { class: 'note' }, viewTz ? `時刻は ${viewTz} の時刻として登録します（メインカレンダーのタイムゾーン）` : '時刻はこのブラウザのタイムゾーンの時刻として登録します'),
          mainErr)),
        h('div', { class: 'row' }, h('span', { class: 'lb' }, '場所'), h('div', { class: 'grow' }, locIn, locSaved)));
    }
    const subLine = h('div', { class: 'sub' });
    function drawSub() {
      if (!parent) return;
      const a = new Date(parent.start.dateTime);
      const b = new Date(parent.end.dateTime);
      subLine.textContent = `${isNew ? '作成済み：' : ''}${parent.summary || '（無題）'}　${hm(a)}〜${hm(b)}${parent.location ? `　${parent.location}` : ''}`;
    }

    // 移動する人：自分だけ／ゲストも一緒。ゲストも一緒なら、本番のゲストの中から一緒に移動する人にチェックを入れる
    // （チェックした人だけを移動の予定に招待する。招待メールが飛ぶので最初は誰にもチェックしない。自分は常に入る）
    const guestList = opts.guests || (parent?.attendees || [])
      .filter((a) => a.email && !a.resource && !a.self)
      .map((a) => ({ email: a.email, name: a.displayName || '' }));
    const guestOn = new Set((st.guestOn || []).map((e) => e.toLowerCase()));
    const pickedGuests = () => guestList.filter((g) => guestOn.has(g.email.toLowerCase())).map((g) => g.email);
    const showGuestRow = opts.deferred || guestList.length > 0;
    const guestBox = h('div', { class: 'guests' });
    function drawGuests() {
      guestBox.hidden = !st.withGuests;
      if (!st.withGuests) return;
      if (!guestList.length) {
        guestBox.replaceChildren(h('div', { class: 'note' }, 'まだゲストがいません。Googleの画面でゲストを追加してから、もう一度ここを開くと選べます。'));
        return;
      }
      const n = pickedGuests().length;
      const all = n === guestList.length;
      const setAll = () => {
        for (const g of guestList) all ? guestOn.delete(g.email.toLowerCase()) : guestOn.add(g.email.toLowerCase());
        st.guestOn = [...guestOn];
        drawGuests();
      };
      guestBox.replaceChildren(
        h('div', { class: 'ghead' },
          h('span', { class: 'note' }, n ? `一緒に移動する人：${n}／${guestList.length}人` : '一緒に移動する人にチェックを入れてください（誰もいなければ自分だけ）'),
          h('button', { class: 'gall', type: 'button', onclick: setAll }, all ? '全員を外す' : '全員を選ぶ')),
        // Googleの編集画面はクリックの既定動作を取り消すので、チェックの切り替えは自分で行う（2026-12-12 実画面で確認）
        ...guestList.map((g, i) => h('label', { class: 'guest', onclick: (e) => {
          e.preventDefault();
          const k = g.email.toLowerCase();
          if (guestOn.has(k)) guestOn.delete(k); else guestOn.add(k);
          st.guestOn = [...guestOn];
          drawGuests();
          guestBox.querySelectorAll('.guest input')[i]?.focus();
        } },
          h('input', { type: 'checkbox', checked: guestOn.has(g.email.toLowerCase()) }),
          h('span', { class: 'gname' }, g.name || g.email),
          g.name ? h('span', { class: 'gmail' }, g.email) : null)));
    }
    const guestChips = chips(['me', 'guests'], st.withGuests ? 'guests' : 'me',
      (v) => (v === 'me' ? '自分だけ' : 'ゲストも一緒'),
      (v) => { st.withGuests = v === 'guests'; drawGuests(); update(); });
    const dirChips = chips(['before', 'after', 'both'], st.dir, (d) => ({ before: '前だけ', after: '後だけ', both: '前後両方' }[d]), (v) => { st.dir = v; update(); });
    const memo = h('input', { class: 'place wide', value: st.memo, placeholder: 'メモ（任意・両方の予定に入ります）', oninput: (e) => { st.memo = e.target.value.trim(); } });
    const status = h('div', { class: 'status', 'aria-live': 'polite' });
    const submit = h('button', { class: 'primary', type: 'button', onclick: save }, opts.deferred ? '決定' : '登録する');
    const cancel = h('button', { type: 'button', onclick: closePanel }, 'やめる');

    const linkedBox = h('div', { class: 'linked' });
    const linkedFailed = linked === null;
    linked = linked || [];
    let saving = false;
    function drawLinked() {
      const warn = linkedFailed
        ? h('p', { class: 'err' }, '紐付いた移動を読み込めませんでした。二重に登録しないよう、カレンダーで確かめてから登録してください。')
        : null;
      if (!linked.length) return linkedBox.replaceChildren(...(warn ? [warn] : []));
      linkedBox.replaceChildren(
        ...(warn ? [warn] : []),
        h('div', { class: 'sec-h' }, 'この予定に紐付いた移動'),
        ...linked.map((ev) =>
          h('div', { class: 'lrow' },
            h('span', {}, `${hm(new Date(ev.start.dateTime))}〜${hm(new Date(ev.end.dateTime))}  ${ev.summary}`),
            h('button', { class: 'del', type: 'button', onclick: async (e) => {
              const b = e.currentTarget;
              // 1回目は確認表示だけ。3秒以内にもう一度押したら削除
              if (!b.dataset.armed) {
                b.dataset.armed = '1';
                b.textContent = 'もう一度押すと削除';
                setTimeout(() => { if (b.isConnected && !b.disabled) { delete b.dataset.armed; b.textContent = '削除'; } }, 3000);
                return;
              }
              b.disabled = true;
              try { await send({ type: 'deleteEvent', eventId: ev.id, parentId: parent.id }); linked = linked.filter((x) => x.id !== ev.id); drawLinked(); }
              catch (err) { b.disabled = false; delete b.dataset.armed; b.textContent = '削除'; status.textContent = err.message; }
            } }, '削除'))
        )
      );
    }

    function activeDirs() {
      return st.dir === 'both' ? ['before', 'after'] : [st.dir];
    }

    // 入力の不備の知らせ。直ったら、その知らせだけを消す（登録結果の表示は消さない）
    let hint = '';
    function setHint(msg) {
      if (msg) { status.textContent = msg; hint = msg; }
      else if (hint && status.textContent === hint) { status.textContent = ''; hint = ''; }
    }
    function update() {
      const draft = parent ? null : T.buildMain(mainInput(), viewTz);
      const bad = activeDirs().some((d) => !st[d].minutes);
      const msg = draft?.error || (bad ? '所要時間は5〜720分で入れてください。' : '');
      submit.disabled = saving || Boolean(msg) || !activeDirs().length;
      setHint(msg);
      if (mainErr) {
        mainErr.textContent = draft?.error || '';
        for (const [k, el] of Object.entries(mainFields)) el.toggleAttribute('aria-invalid', draft?.field === k);
      }
      const p = parentLike();
      for (const dir of ['before', 'after']) {
        const on = activeDirs().includes(dir);
        sections[dir].hidden = !on;
        if (!on) continue;
        if (!p) { previews[dir].textContent = '（本番の日時を直すと、ここに時刻が出ます）'; continue; }
        if (!st[dir].minutes) { previews[dir].textContent = '（所要時間を入れると、ここに時刻が出ます）'; continue; }
        const w = T.travelWindow(p, dir, st[dir].minutes);
        const priv = T.isPrivate({ fromPlace: findSaved(st[dir].from), toPlace: findSaved(st[dir].to) });
        previews[dir].textContent = `${hm(w.start)}〜${hm(w.end)}　${T.buildTitle({ ...st[dir], direction: dir }, titleFormat)}${priv ? '　（非公開の地点を含むので、住所と経路リンクは入れません）' : ''}`;
      }
    }

    async function save() {
      if (saving) return;
      if (opts.deferred) {
        const items = activeDirs().map((dir) => ({
          direction: dir, ...st[dir], memo: st.memo, withGuests: st.withGuests, ...(st.withGuests ? { guestEmails: pickedGuests() } : {}),
          fromPlace: findSaved(st[dir].from), toPlace: findSaved(st[dir].to),
        }));
        opts.onDecide(items, structuredClone(st));
        closePanel();
        return;
      }
      saving = true;
      busy = true;
      const seq = panelSeq;
      submit.disabled = true;
      cancel.disabled = true;
      status.textContent = '登録中…（終わるまで閉じられません。最長20秒ほどかかります）';
      const items = activeDirs().map((dir) => ({
        direction: dir, ...st[dir], memo: st.memo, withGuests: st.withGuests, ...(st.withGuests ? { guestEmails: pickedGuests() } : {}),
        fromPlace: findSaved(st[dir].from), toPlace: findSaved(st[dir].to),
      }));
      const wasNew = !parent;
      let results;
      try {
        if (!parent) {
          const draft = T.buildMain(mainInput(), viewTz);
          if (draft.error) throw new Error(draft.error);
          const res = await send({ type: 'createWithTravel', main: draft.event, items });
          // 本番はできた。ここから先の押し直しでは本番を作り直さず、移動だけを送る
          parent = res.parent;
          results = res.results;
          mainBox.replaceWith(subLine);
          drawSub();
          titleEl.textContent = '移動を追加';
        } else {
          results = await send({ type: 'createTravel', parent, items, parentCal: opts.parentCal });
        }
      } catch (e) {
        // 作れたかどうかの応答が返らなかった時。打ち切りや通信エラーでは、Google側でできている場合がある
        // （その時はエラー文で「カレンダーで確かめてから押し直す」よう伝える）
        saving = false;
        busy = false;
        cancel.disabled = false;
        status.textContent = e.message;
        update();
        status.textContent = e.message;
        return;
      }
      busy = false;
      cancel.disabled = false;
      {
        const okDirs = results.filter((r) => r.ok).map((r) => r.direction);
        const failed = results.filter((r) => !r.ok);
        linked = linked.concat(results.filter((r) => r.ok).map((r) => r.event));
        drawLinked();
        const used = [...items.flatMap((i) => [i.from, i.to]), wasNew && mn.location].filter(Boolean);
        const nextPlaces = [...new Set([...used, ...places])].slice(0, 15);
        // 前回の値の保存は、登録の成否と切り離す（保存に失敗しても、登録できた事実を上書きしない）
        try {
          await chrome.storage.sync.set({
            places: nextPlaces,
            prefs: { dir: st.dir, withGuests: st.withGuests, before: { minutes: st.before.minutes, mode: st.before.mode, from: st.before.from }, after: { minutes: st.after.minutes, mode: st.after.mode, to: st.after.to } },
          });
        } catch { /* 次回の初期値が前回のままになるだけ */ }
        if (!failed.length) {
          status.textContent = `${wasNew ? '本番の予定と' : ''}${okDirs.length}件の移動を登録しました。`;
          overlay.querySelector('.panel').classList.add('locked'); // 閉じるまでの間に押し直せないように
          setTimeout(() => { if (seq === panelSeq) closePanel(); }, 1200);
          return;
        }
        // できた方向は入力から外し、失敗した方向だけ押し直せるようにする
        if (okDirs.length) {
          st.dir = failed[0].direction;
          dirChips.redraw(st.dir);
        }
        status.textContent = `${wasNew ? '本番の予定は登録済み（閉じた後は、カレンダーでその予定を開いて「移動を追加」から足せます）。' : ''}${okDirs.length ? `${okDirs.map((d) => (d === 'before' ? '行き' : '帰り')).join('・')}は登録済み。` : ''}${failed.map((f) => `${f.direction === 'before' ? '行き' : '帰り'}は失敗: ${f.error}`).join(' ')}`;
        saving = false;
        update();
      }
    }

    const titleEl = h('div', { class: 'title' }, isNew ? '予定と移動を作成' : opts.deferred ? '移動の設定' : '移動を追加');
    drawSub();
    // 表示画面から開いた時は、本番をGoogleの編集画面で開くボタンを出す（ゲスト・Meet・公開設定などはそちらで）
    const editUrl = !opts.deferred && parent?.htmlLink ? T.editUrlOf(parent.htmlLink, location.pathname) : '';
    if (editUrl) {
      subLine.append(' ', h('button', { class: 'linkbtn', type: 'button', onclick: () => { closePanel(); location.href = editUrl; } }, '本番の予定を編集'));
    }
    overlay.replaceChildren(
      h(
        'div',
        { class: 'panel', role: 'document' },
        datalist,
        titleEl,
        isNew ? mainBox : subLine,
        linkedBox,
        h('div', { class: 'row' }, h('span', { class: 'lb' }, '入れる所'), dirChips),
        showGuestRow && h('div', { class: 'row' }, h('span', { class: 'lb' }, '移動する人'), h('div', { class: 'grow' }, guestChips, guestBox,
          h('div', { class: 'note' }, 'チェックした人を移動の予定にも招待します（招待メールが届きます）。会議室は招待しません。'))),
        section('before'),
        section('after'),
        h('div', { class: 'row' }, h('span', { class: 'lb' }, 'メモ'), memo),
        h('div', { class: 'actions' }, status, cancel, submit)
      )
    );
    drawGuests();
    drawLinked();
    update();
    if (titleIn) titleIn.focus();
    else (root.querySelector('.panel .chip.on') || root.querySelector('.panel .chip'))?.focus();
  }

  // 見た目はGoogleカレンダー（Material 3）に揃える：青の丸いボタン、薄い灰色の塗りの入力欄、角丸のチップ
  function CSS() {
    return `
:host{all:initial}
*{box-sizing:border-box;font-family:"Google Sans","Google Sans Text",Roboto,"Noto Sans JP","Hiragino Sans",sans-serif}
[hidden]{display:none!important}
svg{width:20px;height:20px;fill:currentColor;flex:0 0 auto}
.fab{position:fixed;z-index:2147483646;display:inline-flex;align-items:center;gap:8px;height:40px;padding:0 18px 0 14px;border:none;border-radius:16px;background:#fff;color:#1f1f1f;font-size:14px;font-weight:500;letter-spacing:.1px;cursor:pointer;box-shadow:0 1px 2px rgba(0,0,0,.3),0 1px 3px 1px rgba(0,0,0,.15)}
.fab svg{color:#0b57d0}
.fab:hover{background:#f6f9fe;box-shadow:0 1px 3px rgba(0,0,0,.3),0 4px 8px 3px rgba(0,0,0,.15)}
.overlay{position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.32);display:flex;align-items:center;justify-content:center;padding:16px}
.panel.locked{pointer-events:none;opacity:.85}
.panel:focus{outline:none}
.panel{width:min(640px,100%);max-height:calc(100vh - 32px);overflow:auto;background:#fff;color:#1f1f1f;border-radius:28px;padding:24px;box-shadow:0 2px 6px 2px rgba(0,0,0,.15),0 1px 2px rgba(0,0,0,.3);font-size:14px}
.loading{padding:24px;text-align:center;color:#444746}
.title{font-size:22px;line-height:28px;font-weight:400;margin-bottom:4px}
.sub{color:#444746;margin-bottom:12px;line-height:20px}
.sec{border-top:1px solid #e1e3e1;padding:14px 0 6px;margin:6px 0 0}
.sec.main{border-top:none;padding-top:4px}
.sec-h{font-size:14px;font-weight:500;color:#1f1f1f;margin-bottom:8px}
.row{display:flex;gap:12px;align-items:flex-start;margin:8px 0}
.lb{flex:0 0 72px;white-space:nowrap;color:#444746;padding-top:7px;font-size:14px}
.grow{flex:1;min-width:0}
.chips{display:flex;flex-wrap:wrap;gap:8px;flex:1}
.chip{height:32px;border:1px solid #747775;background:#fff;border-radius:8px;padding:0 12px;font-size:14px;font-weight:500;cursor:pointer;color:#444746}
.chip:hover{background:#f2f2f2}
.chip.on{background:#c2e7ff;border-color:#c2e7ff;color:#001d35}
.chip.ghost{border-style:dashed}
.guests{margin-top:8px;display:flex;flex-direction:column;gap:2px}
.ghead{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px}
.ghead .note{margin:0}
.gall{height:32px;padding:0 12px;border:none;border-radius:16px;background:none;color:#0b57d0;font-size:14px;font-weight:500;cursor:pointer;flex:none}
.gall:hover{background:#0b57d014}
.guests>.note{margin:0 0 4px}
.guest{display:flex;align-items:center;gap:12px;min-height:40px;padding:0 8px;border-radius:8px;cursor:pointer;font-size:14px;color:#1f1f1f}
.guest:hover{background:#f2f2f2}
.guest input{width:18px;height:18px;margin:0 3px;accent-color:#0b57d0;flex:none}
.gname{font-weight:500}
.gmail{color:#444746;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.saved{margin-top:8px}
.custom{display:inline-flex;align-items:center;gap:6px;margin-top:8px;color:#444746;font-size:14px}
.num{width:72px;height:36px;padding:0 10px;border:none;border-bottom:1px solid #747775;border-radius:4px 4px 0 0;background:#e9eef6;font-size:14px;color:#1f1f1f}
.route{display:flex;gap:8px;align-items:center;flex:1}
.place{flex:1;min-width:0;height:36px;padding:0 12px;border:none;border-bottom:1px solid #747775;border-radius:4px 4px 0 0;background:#e9eef6;font-size:14px;color:#1f1f1f}
.place:focus,.num:focus{outline:none;border-bottom:2px solid #0b57d0;background:#e2e8f2}
.when{display:flex;gap:8px;align-items:center;flex:1}
.when .dt{flex:0 1 auto;width:auto}
.note{margin-top:6px;color:#444746;font-size:12px;line-height:16px}
.field-err{margin-top:6px;font-size:12px}
.field-err:empty{display:none}
input[aria-invalid]{border-bottom:2px solid #b3261e}
.grow > .place{display:block;width:100%}
.swap{display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;border:none;background:none;border-radius:50%;color:#444746;cursor:pointer}
.swap:hover{background:#f2f2f2}
.preview{margin-top:8px;padding:8px 12px;background:#f0f4f9;border-radius:8px;color:#1f1f1f;font-size:13px;line-height:20px}
.linked{margin-bottom:6px}
.lrow{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid #e1e3e1}
.del,.linkbtn{border:none;background:none;color:#0b57d0;cursor:pointer;font-size:14px;font-weight:500;padding:6px 12px;border-radius:20px}
.del{color:#b3261e}
.del:hover,.linkbtn:hover{background:#f2f2f2}
.actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-top:20px}
.status{flex:1;color:#444746;font-size:13px}
button{font-size:14px}
.actions button{height:40px;border:none;background:none;color:#0b57d0;border-radius:20px;padding:0 16px;font-weight:500;cursor:pointer}
.actions button:hover{background:#f2f2f2}
.actions .primary{background:#0b57d0;color:#fff;padding:0 24px}
.actions .primary:hover{background:#0a4fc0;box-shadow:0 1px 2px rgba(0,0,0,.3),0 1px 3px 1px rgba(0,0,0,.15)}
.actions button:disabled{opacity:.38;cursor:default;background:none}
.actions .primary:disabled{background:#1f1f1f1f;color:#1f1f1f}
.err{color:#b3261e;line-height:20px}
.toast{position:fixed;left:24px;bottom:24px;z-index:2147483647;max-width:min(560px,calc(100vw - 48px));padding:14px 16px;border-radius:4px;background:#303030;color:#f2f2f2;font-size:14px;line-height:20px;box-shadow:0 2px 6px 2px rgba(0,0,0,.15),0 1px 2px rgba(0,0,0,.3);cursor:pointer}
`;
  }
})();
