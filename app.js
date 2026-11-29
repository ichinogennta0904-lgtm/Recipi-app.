'use strict';
/* ========== ユーティリティ ========== */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const BASE_TITLE = document.title;

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === false || v == null) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e[k] = v;
    else e.setAttribute(k, v === true && !k.startsWith('aria-') ? '' : String(v));
  }
  for (const c of kids.flat()) {
    if (c == null || c === false) continue;
    e.append(c.nodeType ? c : document.createTextNode(c));
  }
  return e;
}

const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} }
};

/* 動画データは容量が大きくなるのでIndexedDBに保存 */
const idb = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('ryuji-recipes', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  get(k) {
    return new Promise(res => {
      try {
        const q = this.db.transaction('kv').objectStore('kv').get(k);
        q.onsuccess = () => res(q.result);
        q.onerror = () => res(undefined);
      } catch (e) { res(undefined); }
    });
  },
  set(k, v) {
    return new Promise(res => {
      try {
        const t = this.db.transaction('kv', 'readwrite');
        t.objectStore('kv').put(v, k);
        t.oncomplete = () => res(true);
        t.onerror = () => res(false);
      } catch (e) { res(false); }
    });
  }
};

/* ========== 状態 ========== */
const state = {
  videos: [], next: null, uploads: null,
  fav: new Set(LS.get('rr_fav', [])),
  q: '', onlyRecipe: true, onlyFav: false
};
const isSample = v => String(v.id).startsWith('sample');
const fmtDate = d => d ? new Date(d).toLocaleDateString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric' }) : '';

/* ========== 概要欄 → 材料・手順 ========== */
const HEAD = /^[【\[■□●○◆◇▼▽▶▷★☆◎]|^.{1,20}[】\]]\s*$/;
const ING = /(材料|Ingredients)/i, STEP = /(作り方|手順|Steps?|How to)/i;
const clean = s => s.replace(/^[・･\-\*•]\s*/, '').trim();
const stripNum = s => s.replace(/^[①-⑳❶-❿]\s*/, '').replace(/^[0-9０-９]+[.．、)）]\s*/, '').trim();

function parseDesc(desc) {
  const lines = (desc || '').split(/\r?\n/).map(l => l.trim());
  let mode = null; const ing = [], steps = [];
  for (const l of lines) {
    if (!l) continue;
    if (HEAD.test(l) && l.length < 40) {
      if (ING.test(l) && !STEP.test(l)) mode = 'ing';
      else if (STEP.test(l)) mode = 'step';
      else mode = null;
      continue;
    }
    if (mode === 'ing') ing.push(clean(l));
    else if (mode === 'step') steps.push(stripNum(clean(l)));
  }
  return { ing: ing.slice(0, 60), steps: steps.slice(0, 40) };
}
function splitIng(l) {
  const m = l.match(/^(.+?)\s*(?:\.{2,}|…+|[:：]|\s{2,}|\s)\s*((?:[0-9０-９½¼¾約].*|適量|少々|お好み.*|ひとつまみ))$/);
  return m ? [m[1], m[2]] : [l, ''];
}
function toVideo(id, title, date, thumb, desc) {
  const p = parseDesc(desc);
  return { id, t: title, d: date, th: thumb, ing: p.ing, steps: p.steps, raw: (desc || '').slice(0, 2500) };
}

/* 手順の文章から「2分」「1分30秒」「5〜10分」などを拾ってタイマーボタンにする */
function findTimes(s) {
  const z = (s || '').replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  const re = /(\d+)(?:\s*[〜~～]\s*(\d+))?\s*(時間|分|秒)(?!の)/g;
  const U = { '時間': 3600, '分': 60, '秒': 1 };
  const out = []; let m, last = -1;
  while ((m = re.exec(z))) {
    const sec = parseInt(m[1], 10) * U[m[3]];
    const lab = m[2] ? `${m[0]}(${m[1]}${m[3]})` : m[0];
    if (out.length && m.index === last) {
      const o = out[out.length - 1];
      o.sec += sec; o.label = o.label.replace(/\(.*\)$/, '') + m[0];
    } else out.push({ sec, label: lab });
    last = m.index + m[0].length;
  }
  return out.filter(t => t.sec > 0 && t.sec <= 86400);
}

/* ========== 保存・読み込み・取得 ========== */
async function persist() {
  const real = state.videos.filter(v => !isSample(v));
  await idb.set('videos', real);
  await idb.set('next', state.next);
  await idb.set('uploads', state.uploads);
}
function setStatus(t) { $('#status').textContent = t; }

async function yt(path, params) {
  const u = new URL('https://www.googleapis.com/youtube/v3/' + path);
  for (const [k, v] of Object.entries({ ...params, key: $('#apiKey').value.trim() })) if (v != null) u.searchParams.set(k, v);
  const r = await fetch(u);
  if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error?.message || ('HTTP ' + r.status)); }
  return r.json();
}
async function fetchVideos(reset) {
  if (!$('#apiKey').value.trim()) { setStatus('APIキーを入力してください。'); return; }
  LS.set('rr_key', $('#apiKey').value.trim()); LS.set('rr_handle', $('#handle').value.trim());
  try {
    if (reset || !state.uploads) {
      setStatus('チャンネルを検索中…');
      const c = await yt('channels', { part: 'contentDetails', forHandle: $('#handle').value.trim() });
      if (!c.items?.length) throw new Error('チャンネルが見つかりません');
      state.uploads = c.items[0].contentDetails.relatedPlaylists.uploads;
      state.next = null; if (reset) state.videos = [];
    } else state.videos = state.videos.filter(v => !isSample(v));
    const want = Math.max(50, parseInt($('#batch').value, 10) || 200);
    let got = 0;
    const have = new Set(state.videos.map(v => v.id)); // 新着追加で位置がずれても重複させない
    do {
      setStatus(`取得中… ${state.videos.length}件`);
      const r = await yt('playlistItems', { part: 'snippet', playlistId: state.uploads, maxResults: 50, pageToken: state.next });
      for (const it of r.items) {
        const s = it.snippet;
        if (s.title === 'Private video' || s.title === 'Deleted video') continue;
        if (have.has(s.resourceId.videoId)) continue;
        have.add(s.resourceId.videoId);
        state.videos.push(toVideo(s.resourceId.videoId, s.title, s.publishedAt, (s.thumbnails?.medium || s.thumbnails?.default || {}).url, s.description));
        got++;
      }
      state.next = r.nextPageToken || null;
    } while (state.next && got < want);
    await persist();
    LS.set('rr_lastcheck', Date.now());
    setStatus(`完了:${state.videos.length}件を保存しました。`);
    render();
  } catch (e) { setStatus('エラー: ' + e.message); }
}

/* 新着だけ取得: 最新の動画から順に読み、保存済みの動画に当たったところで止める */
let checking = false, toastTimer = null;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
}
async function fetchNew(auto) {
  if (checking) return;
  const quiet = msg => { if (!auto) toast(msg); };
  if (!$('#apiKey').value.trim()) {
    if (!auto) { toast('先に設定でAPIキーを入力してください'); $('#set').showModal(); }
    return;
  }
  if (!navigator.onLine) { quiet('オフラインです。通信できる場所でもう一度どうぞ'); return; }
  const real = state.videos.filter(v => !isSample(v));
  if (!real.length) {
    if (!auto) { toast('先に「動画を取得する」で最初の取得をしてください'); $('#set').showModal(); }
    return;
  }
  checking = true; $('#btnNew').classList.add('busy');
  try {
    LS.set('rr_key', $('#apiKey').value.trim());
    if (!state.uploads) {
      const c = await yt('channels', { part: 'contentDetails', forHandle: $('#handle').value.trim() });
      if (!c.items?.length) throw new Error('チャンネルが見つかりません');
      state.uploads = c.items[0].contentDetails.relatedPlaylists.uploads;
    }
    const known = new Set(real.map(v => v.id));
    const fresh = []; let token = null, hitKnown = false, pages = 0;
    while (!hitKnown && pages < 20) {
      const r = await yt('playlistItems', { part: 'snippet', playlistId: state.uploads, maxResults: 50, pageToken: token });
      pages++;
      for (const it of r.items) {
        const s = it.snippet, id = s.resourceId.videoId;
        if (known.has(id)) { hitKnown = true; break; }
        if (s.title === 'Private video' || s.title === 'Deleted video') continue;
        fresh.push(toVideo(id, s.title, s.publishedAt, (s.thumbnails?.medium || s.thumbnails?.default || {}).url, s.description));
      }
      token = r.nextPageToken || null;
      if (!token) break;
    }
    state.videos = [...fresh, ...real];
    if (fresh.length) await persist();
    LS.set('rr_lastcheck', Date.now());
    render();
    if (fresh.length) {
      const withRecipe = fresh.filter(v => v.ing.length).length;
      toast(`${fresh.length}件の新着を追加しました(レシピあり${withRecipe}件)`);
    } else quiet('新着はありません');
    if (!hitKnown && pages >= 20) toast('新着が多いため一部だけ追加しました。設定の「動画を取得する」で取り直してください');
  } catch (e) {
    quiet('新着の確認に失敗: ' + e.message);
    setStatus('エラー: ' + e.message);
  } finally {
    checking = false; $('#btnNew').classList.remove('busy');
  }
}

async function exportData() {
  const videos = state.videos.filter(v => !isSample(v));
  if (!videos.length) { setStatus('書き出すデータがありません。'); return; }
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const file = new File([JSON.stringify({ app: 'ryuji-recipes', version: 1, videos })], `ryuji-recipes-${stamp}.json`, { type: 'application/json' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  const a = el('a', { href: URL.createObjectURL(file), download: file.name });
  document.body.append(a); a.click(); a.remove();
  setStatus(`${videos.length}件を書き出しました。`);
}
async function importData(file) {
  try {
    const j = JSON.parse(await file.text());
    const arr = Array.isArray(j) ? j : j.videos;
    if (!Array.isArray(arr)) throw new Error('ファイルの形式が違います');
    const ok = arr.filter(v => v && v.id && v.t).map(v => ({
      id: String(v.id), t: String(v.t), d: v.d ? String(v.d) : '',
      th: /^https:\/\//.test(v.th || '') ? v.th : '',
      ing: Array.isArray(v.ing) ? v.ing.map(String) : [],
      steps: Array.isArray(v.steps) ? v.steps.map(String) : [],
      raw: String(v.raw || '').slice(0, 2500)
    }));
    const map = new Map(state.videos.filter(v => !isSample(v)).map(v => [v.id, v]));
    for (const v of ok) map.set(v.id, v);
    state.videos = [...map.values()].sort((a, b) => (b.d || '').localeCompare(a.d || ''));
    await persist();
    setStatus(`${ok.length}件を読み込みました(合計${state.videos.length}件)。`);
    render();
  } catch (e) { setStatus('読み込み失敗: ' + e.message); }
}

/* ========== 一覧 ========== */
function render() {
  const q = state.q.trim().toLowerCase();
  const rows = state.videos.filter(v =>
    (!state.onlyRecipe || v.ing.length) &&
    (!state.onlyFav || state.fav.has(v.id)) &&
    (!q || (v.t + ' ' + v.ing.join(' ')).toLowerCase().includes(q)));
  const sample = state.videos.length && state.videos.every(isSample);
  $('#meta').textContent = state.videos.length ? `${rows.length}件を表示(保存済み ${state.videos.length}件)` + (sample ? ' ・サンプルデータ' : '') : '';
  const list = $('#list'); list.textContent = '';
  if (!state.videos.length) {
    list.append(el('div', { class: 'empty' },
      el('p', {}, 'まだレシピがありません。'),
      el('p', {}, 'PCで書き出したファイルを読み込むか、サンプルで動きを試せます。'),
      el('div', { class: 'bar' },
        el('button', { class: 'primary', onclick: () => $('#fileIn').click() }, 'ファイルを読み込む'),
        el('button', { onclick: loadSample }, 'サンプルで試す'),
        el('button', { onclick: () => $('#set').showModal() }, '設定を開く'))));
  } else if (!rows.length) {
    list.append(el('div', { class: 'empty' }, '条件に合う動画がありません。'));
  } else {
    const t = el('table');
    for (const v of rows) {
      const tr = el('tr', { class: 'row', onclick: () => openDetail(v) });
      const th = el('td', { class: 'th' }, v.th ? el('img', { src: v.th, loading: 'lazy', alt: '' }) : null);
      const ti = el('td', {}, v.t, v.ing.length ? null : el('span', { class: 'badge' }, 'レシピ未検出'));
      const da = el('td', { class: 'date' }, fmtDate(v.d));
      const star = el('button', {
        class: 'star' + (state.fav.has(v.id) ? ' on' : ''), 'aria-label': 'お気に入り',
        onclick: e => {
          e.stopPropagation();
          state.fav.has(v.id) ? state.fav.delete(v.id) : state.fav.add(v.id);
          LS.set('rr_fav', [...state.fav]); render();
        }
      }, '★');
      tr.append(th, ti, da, el('td', { class: 'fav' }, star));
      t.append(tr);
    }
    list.append(t);
  }
  $('#btnMore').hidden = !(state.next && !sample);
}

/* ========== 詳細・調理モード ========== */
let cur = null, tab = 'ing', ci = 0, detailOpen = false;

function timerBtns(text, big) {
  const ts = findTimes(text);
  if (!ts.length) return null;
  return el('div', { class: 'tbtns' }, ts.map(t =>
    el('button', { class: 'tbtn' + (big ? ' big' : ''), onclick: () => addTimer(t.sec, t.label) }, '⏱ ' + t.label)));
}
function ingList(v) {
  return el('ul', { class: 'ing' }, v.ing.map(l => {
    const [n, a] = splitIng(l);
    return el('li', {}, el('label', { class: 'ingrow' }, el('input', { type: 'checkbox' }), el('span', {}, n), el('span', { class: 'amt' }, a)));
  }));
}
function wakeBtn() { return el('button', { class: 'wakeBtn', 'aria-label': '画面を点灯したままにする', onclick: toggleWake }, '💡'); }
function timerOpenBtn() { return el('button', { class: 'tOpen', 'aria-label': 'タイマー', onclick: () => $('#tsheet').showModal() }, '⏱'); }

function openDetail(v) {
  cur = v; tab = v.ing.length ? 'ing' : (v.steps.length ? 'step' : 'ing'); ci = 0;
  detailOpen = true; history.pushState({ detail: 1 }, '');
  $('#detail').hidden = false; document.body.style.overflow = 'hidden';
  drawDetail(); $('#detail').scrollTop = 0; syncWake();
}
function hideDetail() {
  detailOpen = false; cur = null;
  $('#detail').hidden = true; document.body.style.overflow = '';
  syncWake();
}
function closeDetail() {
  if (history.state && history.state.detail) history.back(); else hideDetail();
}
addEventListener('popstate', () => { if (detailOpen) hideDetail(); });

function drawDetail() {
  const d = $('#detail'); d.textContent = ''; const v = cur;
  d.append(el('div', { class: 'dtop' }, el('button', { onclick: closeDetail }, '← 一覧'), el('span', { class: 'sp' }), wakeBtn(), timerOpenBtn()));
  const w = el('div', { class: 'wrap dpad' });
  w.append(el('h2', { class: 'dt' }, v.t));
  if (!isSample(v)) w.append(el('a', { class: 'ylink', href: 'https://www.youtube.com/watch?v=' + encodeURIComponent(v.id), target: '_blank', rel: 'noopener' }, '▶ YouTubeで動画を見る'));
  w.append(el('div', { class: 'tabs', role: 'tablist' }, [['ing', '材料'], ['step', '手順'], ['cook', '調理モード']].map(([k, l]) =>
    el('button', { role: 'tab', 'aria-selected': tab === k, onclick: () => { tab = k; drawDetail(); d.scrollTop = 0; } }, l))));
  const panel = el('div', { id: 'panel' }); w.append(panel);
  d.append(w); drawPanel(); updWakeUI();
}
function drawPanel() {
  const p = $('#panel'); p.textContent = ''; const v = cur;
  if (tab === 'ing') {
    if (v.ing.length) p.append(ingList(v)); else p.append(el('p', { class: 'note' }, '材料を判別できませんでした。下の原文をご確認ください。'));
    drawRaw(p);
  } else if (tab === 'step') {
    if (v.steps.length) p.append(el('ol', { class: 'steps' }, v.steps.map(s => el('li', {}, s, timerBtns(s, false)))));
    else p.append(el('p', { class: 'note' }, '手順を判別できませんでした。下の原文をご確認ください。'));
    drawRaw(p);
  } else drawCook(p);
}
function drawRaw(p) {
  if (!cur.raw) return;
  p.append(el('details', {}, el('summary', {}, '概要欄の原文を見る'), el('pre', {}, cur.raw)));
}
function drawCook(p) {
  const st = cur.steps;
  if (!st.length) { p.append(el('p', { class: 'note' }, '手順を判別できなかったため、調理モードは使えません。')); return; }
  const card = el('div', { class: 'cstep' }, st[ci]);
  let x0 = null;
  card.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; }, { passive: true });
  card.addEventListener('touchend', e => {
    if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; x0 = null;
    if (dx < -70 && ci < st.length - 1) { ci++; drawPanel(); } else if (dx > 70 && ci > 0) { ci--; drawPanel(); }
  });
  p.append(
    el('div', { class: 'cmeta' }, `手順 ${ci + 1} / ${st.length}`),
    el('div', { class: 'prog' }, el('div', { style: `width:${(ci + 1) / st.length * 100}%` })),
    card, timerBtns(st[ci], true),
    el('div', { class: 'cnav' },
      el('button', { disabled: ci === 0, onclick: () => { ci--; drawPanel(); } }, '← 前へ'),
      el('button', { class: 'primary', disabled: ci === st.length - 1, onclick: () => { ci++; drawPanel(); } }, ci === st.length - 1 ? '完成 🎉' : '次へ →')),
    el('details', {}, el('summary', {}, '材料を見る'), cur.ing.length ? ingList(cur) : el('p', { class: 'note' }, '材料なし')));
}

/* ========== 画面の常時点灯(Wake Lock) ========== */
let wl = null;
const wakeSupported = 'wakeLock' in navigator;
const wakeWanted = () => LS.get('rr_wake', true) && (detailOpen || timers.some(t => !t.fired));
async function syncWake() {
  const want = wakeWanted();
  if (want && !wl && wakeSupported && document.visibilityState === 'visible') {
    try {
      wl = await navigator.wakeLock.request('screen');
      wl.addEventListener('release', () => { wl = null; updWakeUI(); });
    } catch (e) { wl = null; }
  } else if (!want && wl) { try { await wl.release(); } catch (e) {} wl = null; }
  updWakeUI();
}
function toggleWake() { LS.set('rr_wake', !LS.get('rr_wake', true)); syncWake(); }
function updWakeUI() {
  const on = LS.get('rr_wake', true);
  for (const b of $$('.wakeBtn')) {
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.classList.toggle('active', !!wl);
    // 上部バーは幅が狭いので絵文字だけ(ON/OFFは明るさで区別)。詳細画面では文字も出す
    const compact = !!b.closest('header');
    b.textContent = compact ? '💡' : (wakeSupported ? (on ? '💡 ON' : '💡 OFF') : '💡 非対応');
    b.title = wakeSupported ? '調理中に画面が暗くならないようにします' : 'このブラウザは画面の常時点灯に対応していません';
  }
}

/* ========== タイマー ========== */
let timers = LS.get('rr_timers', []);
let tickInt = null, alarmInt = null, ac = null;
const saveTimers = () => LS.set('rr_timers', timers);
const fmtTime = s => {
  s = Math.max(0, s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), ss = s % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(ss).padStart(2, '0');
};
function unlockAudio() {
  try {
    ac = ac || new (window.AudioContext || window.webkitAudioContext)();
    if (ac.state === 'suspended') ac.resume();
  } catch (e) {}
}
function beep() {
  if (!ac) return;
  try {
    const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
    o.type = 'sine'; o.frequency.value = 880; o.connect(g); g.connect(ac.destination);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.5, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
    o.start(t); o.stop(t + 0.4);
  } catch (e) {}
}
function startAlarm() {
  if (alarmInt) return;
  const go = () => { beep(); if (navigator.vibrate) navigator.vibrate([300, 150, 300]); };
  go(); alarmInt = setInterval(go, 1500);
}
function stopAlarmIfNone() {
  if (!timers.some(t => t.fired) && alarmInt) { clearInterval(alarmInt); alarmInt = null; }
}
function addTimer(sec, label) {
  if (!(sec > 0)) return;
  unlockAudio();
  timers.push({ id: String(Date.now()) + Math.floor(Math.random() * 1000), label: label || '', endAt: Date.now() + sec * 1000, fired: false });
  saveTimers(); renderTimers(); startTick(); syncWake();
}
function removeTimer(id) {
  timers = timers.filter(t => t.id !== id);
  saveTimers(); renderTimers(); stopAlarmIfNone(); syncWake();
  if (!timers.length) document.title = BASE_TITLE;
}
function renderTimers() {
  const bar = $('#timerbar'); bar.textContent = ''; bar.hidden = !timers.length;
  for (const t of timers) {
    bar.append(el('div', { class: 'tchip' + (t.fired ? ' done' : '') },
      t.label ? el('span', { class: 'lab' }, t.label) : null,
      el('span', { class: 'time', 'data-tid': t.id }, t.fired ? '完了!' : fmtTime(Math.ceil((t.endAt - Date.now()) / 1000))),
      el('button', { onclick: () => removeTimer(t.id), 'aria-label': t.fired ? '止める' : '取り消す' }, t.fired ? '止める' : '✕')));
  }
}
function startTick() { if (!tickInt) { tickInt = setInterval(tick, 250); } tick(); }
function tick() {
  const now = Date.now(); let changed = false;
  for (const t of timers) if (!t.fired && now >= t.endAt) { t.fired = true; changed = true; }
  if (changed) { saveTimers(); renderTimers(); startAlarm(); syncWake(); }
  for (const t of timers) {
    const s = document.querySelector(`[data-tid="${t.id}"]`);
    if (s) s.textContent = t.fired ? '完了!' : fmtTime(Math.ceil((t.endAt - now) / 1000));
  }
  document.title = timers.some(t => t.fired) ? '⏰ タイマー完了' : BASE_TITLE;
  if (!timers.length && tickInt) { clearInterval(tickInt); tickInt = null; }
}

/* ========== サンプル ========== */
function loadSample() {
  state.videos = [
    toVideo('sample1', '【サンプル】レンジで簡単!ねぎ塩豚丼', '2026-11-01T00:00:00Z', '',
      '【材料】1人前\n豚バラ薄切り肉 100g\n長ネギ 1/2本\nごま油 小さじ1\n塩 ひとつまみ\nごはん 丼1杯\n\n【作り方】\n①長ネギをみじん切りにする。\n②耐熱皿に豚肉を広げ、ラップをしてレンジ600Wで2分加熱する。\n③そのまま1分置いて余熱で火を通す。\n④ネギ、ごま油、塩を混ぜ、豚肉にのせる。\n⑤ごはんにのせて完成。'),
    toVideo('sample2', '【サンプル】10分でできる卵スープ', '2026-10-20T00:00:00Z', '',
      '■材料(2人分)\n・水…400ml\n・卵…1個\n・鶏がらスープの素…小さじ2\n・醤油…小さじ1\n\n■作り方\n1. 鍋に水とスープの素を入れて沸かす。\n2. 溶き卵を回し入れ、30秒待つ。\n3. 醤油で味を調える。'),
    toVideo('sample3', '【サンプル】ゆで卵の作り方', '2026-10-15T00:00:00Z', '',
      '【材料】\n卵 4個\n水 適量\n氷 適量\n\n【作り方】\n1. 沸騰したお湯に卵を入れ、6分30秒ゆでる。\n2. 氷水に5〜10分つけて冷やす。\n3. 殻をむいて完成。'),
    toVideo('sample4', '【サンプル】近況報告と質問コーナー', '2026-10-10T00:00:00Z', '', '今日は雑談回です。レシピはありません。')
  ];
  state.next = null; $('#set').close(); render();
}

/* ========== イベント ========== */
$('#q').oninput = e => { state.q = e.target.value; render(); };
$('#fRecipe').onclick = e => { state.onlyRecipe = !state.onlyRecipe; e.currentTarget.setAttribute('aria-pressed', state.onlyRecipe); render(); };
$('#fFav').onclick = e => { state.onlyFav = !state.onlyFav; e.currentTarget.setAttribute('aria-pressed', state.onlyFav); render(); };
$('#btnSettings').onclick = () => $('#set').showModal();
$('#sClose').onclick = () => $('#set').close();
$('#tClose').onclick = () => $('#tsheet').close();
$('#btnFetch').onclick = () => fetchVideos(true);
$('#btnMore').onclick = () => fetchVideos(false);
$('#btnNew').onclick = () => fetchNew(false);
$('#btnFetchNew').onclick = () => { $('#set').close(); fetchNew(false); };
$('#autoNew').onchange = e => LS.set('rr_auto', e.target.checked);
$('#btnSample').onclick = loadSample;
$('#btnExport').onclick = exportData;
$('#btnImport').onclick = () => $('#fileIn').click();
$('#fileIn').onchange = async e => { const f = e.target.files[0]; if (f) { await importData(f); $('#set').showModal(); } e.target.value = ''; };
$('#btnClear').onclick = async () => {
  state.videos = []; state.next = null; state.uploads = null;
  await idb.set('videos', []); await idb.set('next', null); await idb.set('uploads', null);
  setStatus('削除しました。'); render();
};
$$('.tOpen').forEach(b => b.onclick = () => $('#tsheet').showModal());
$$('.wakeBtn').forEach(b => b.onclick = toggleWake);
for (const d of $$('dialog')) d.addEventListener('click', e => { if (e.target === d) d.close(); });

/* タイマー追加ダイアログ */
const PRESETS = [[30, '30秒'], [60, '1分'], [180, '3分'], [300, '5分'], [600, '10分'], [900, '15分']];
$('#presets').append(...PRESETS.map(([s, l]) => el('button', { onclick: () => { addTimer(s, ''); $('#tsheet').close(); } }, l)));
$('#tStart').onclick = () => {
  const m = parseInt($('#tMin').value, 10) || 0, s = parseInt($('#tSec').value, 10) || 0;
  if (m * 60 + s <= 0) return;
  addTimer(m * 60 + s, $('#tLabel').value.trim());
  $('#tMin').value = $('#tSec').value = $('#tLabel').value = ''; $('#tsheet').close();
};

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { syncWake(); tick(); } });

/* ========== 起動 ========== */
(async () => {
  $('#apiKey').value = LS.get('rr_key', '');
  $('#handle').value = LS.get('rr_handle', '@ryuji825');
  $('#autoNew').checked = LS.get('rr_auto', true);
  try {
    await idb.open();
    state.videos = (await idb.get('videos')) || [];
    state.next = (await idb.get('next')) || null;
    state.uploads = (await idb.get('uploads')) || null;
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  } catch (e) {}
  render(); renderTimers(); updWakeUI();
  if (timers.length) startTick();
  syncWake();
  // 起動時の新着確認(前回から30分以上たっているときだけ)
  if (LS.get('rr_auto', true) && Date.now() - LS.get('rr_lastcheck', 0) > 30 * 60 * 1000) fetchNew(true);
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('./sw.js').catch(() => {});
})();
