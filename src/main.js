import './index.css';
import * as store from './lib/store.js';
import { S, today, addDays } from './lib/store.js';
import { wordInsight, feedback, hasKey, getWordImage, testApiKey } from './lib/ai.js';
import { getCachedImage, clearImageCache } from './lib/imageCache.js';
import { speak, stopSpeak, listVoices } from './lib/tts.js';
import { retrievability } from './lib/fsrs.js';

const $view = document.getElementById('view');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const toast = (msg) => { const t = document.getElementById('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 2600); };
let keyHandler = null;
const onKey = (fn) => { keyHandler = fn; };
document.addEventListener('keydown', (e) => { if (keyHandler && !['INPUT', 'TEXTAREA'].includes(e.target.tagName)) keyHandler(e); });

// ---------- Router ----------
const routes = { '': home, learn, review, calendar, words, settings };
function router() {
  const r = location.hash.replace('#/', '').split('?')[0];
  keyHandler = null;
  stopSpeak();
  document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === r));
  $view.style.animation = 'none'; $view.offsetHeight; $view.style.animation = '';
  try {
    (routes[r] || home)();
  } catch (err) {
    console.error('Router error:', err);
    toast('화면 로드 오류: ' + err.message);
  }
}
window.addEventListener('hashchange', router);
document.querySelectorAll('.nav a').forEach((a) => {
  a.addEventListener('click', () => {
    const targetHash = a.getAttribute('href') || '#/';
    if (location.hash === targetHash || (!location.hash && targetHash === '#/')) {
      setTimeout(router, 0);
    }
  });
});

// ---------- Sync ----------
const REMOTE_URL = 'https://dreamnew2000.github.io/English_word_study';
const APK_URL = `${REMOTE_URL}/Memora-debug.apk`;

const hasNativeNaverSync = () => !!(window.MemoraNative && typeof window.MemoraNative.syncNaverWordbook === 'function');
const hasNativeWordbookPicker = () => !!(window.MemoraNative && typeof window.MemoraNative.fetchNaverWordbooks === 'function');
const isNativeNaverLoggedIn = () => {
  try { return !!(hasNativeNaverSync() && window.MemoraNative.isNaverLoggedIn?.()); } catch { return false; }
};
const formatSyncTime = (ts) => {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  } catch { return ''; }
};
const getCachedWordbooks = () => {
  try {
    if (window.MemoraNative?.getCachedNaverWordbooks) {
      const parsed = JSON.parse(window.MemoraNative.getCachedNaverWordbooks() || '[]');
      if (Array.isArray(parsed)) return parsed;
    }
  } catch { /* ignore */ }
  return [];
};
const getSelectedWbIds = () => {
  const sel = S().settings?.selectedWbIds;
  if (Array.isArray(sel) && sel.length) return sel;
  return S().settings?.wbId ? [S().settings.wbId] : [store.DEFAULT_WB_ID];
};
const getActiveWordbookLabel = () => {
  const cached = getCachedWordbooks();
  const sel = getSelectedWbIds();
  if (!cached.length) return '';
  const names = sel.map((id) => cached.find((b) => b.id === id)?.name).filter(Boolean);
  if (!names.length) return '';
  return names.length <= 2 ? names.join(' · ') : `${names.slice(0, 2).join(' · ')} 외 ${names.length - 2}개`;
};

function closeWordbookPicker() {
  document.getElementById('wb-modal')?.remove();
}

function renderWordbookPickerModal({ loading = false, wordbooks = [], selectedIds = [], error = '' } = {}) {
  closeWordbookPicker();
  const modal = document.createElement('div');
  modal.id = 'wb-modal';
  modal.className = 'modal-backdrop';
  const selSet = new Set(selectedIds.length ? selectedIds : getSelectedWbIds());

  let bodyHTML = '';
  if (loading) {
    bodyHTML = `<div style="padding:24px 0;text-align:center">
      <div class="skeleton" style="margin-bottom:10px"></div>
      <div class="skeleton" style="width:75%;margin:0 auto 12px"></div>
      <p class="sub" style="font-size:14px">네이버 영어사전 단어장 목록을 불러오는 중…</p></div>`;
  } else if (error) {
    bodyHTML = `<div class="note" style="border-color:var(--bad)">${esc(error)}</div>
      <div class="wb-actions"><button class="btn primary" id="wb-retry">다시 시도</button><button class="btn" id="wb-close2">닫기</button></div>`;
  } else if (!wordbooks.length) {
    bodyHTML = `<p class="sub" style="padding:18px 0;text-align:center">불러온 네이버 단어장이 없습니다.</p>
      <div class="wb-actions"><button class="btn" id="wb-close2">닫기</button></div>`;
  } else {
    bodyHTML = `
      <p class="sub" style="font-size:13px;line-height:1.5;margin:0">동기화할 단어장을 선택하세요 (여러 개 선택 가능).<br/>기존 학습·복습 기록은 그대로 보존되며, 선택한 단어장이 학습·위젯에 표시됩니다.</p>
      <div class="wb-actions" style="margin-top:-4px">
        <button class="btn" id="wb-sel-all" style="padding:8px 10px;font-size:13px">전체 선택</button>
        <button class="btn" id="wb-sel-none" style="padding:8px 10px;font-size:13px">선택 해제</button>
      </div>
      <div class="wb-list" id="wb-list">
        ${wordbooks.map((wb) => {
          const checked = selSet.has(wb.id);
          const cnt = typeof wb.count === 'number' && wb.count >= 0 ? `<span class="wb-cnt">${wb.count}단어</span>` : '';
          return `<label class="wb-item ${checked ? 'checked' : ''}" data-wbid="${esc(wb.id)}">
            <input type="checkbox" value="${esc(wb.id)}" ${checked ? 'checked' : ''}/>
            <span class="wb-name">${wb.isDefault ? '⭐ ' : '📗 '}${esc(wb.name)}</span>
            ${cnt}
          </label>`;
        }).join('')}
      </div>
      <div class="wb-actions">
        <button class="btn" id="wb-close2" style="flex:0 0 auto">취소</button>
        <button class="btn primary" id="wb-apply">🔄 선택한 단어장 동기화 (<span id="wb-sel-cnt">${selSet.size}</span>개)</button>
      </div>`;
  }

  modal.innerHTML = `<div class="modal-card">
    <div class="modal-head"><h2>📂 동기화할 단어장 선택</h2><button class="btn" id="wb-close" style="padding:6px 12px">✕</button></div>
    ${bodyHTML}
  </div>`;

  document.body.appendChild(modal);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeWordbookPicker(); });
  document.getElementById('wb-close')?.addEventListener('click', closeWordbookPicker);
  document.getElementById('wb-close2')?.addEventListener('click', closeWordbookPicker);
  document.getElementById('wb-retry')?.addEventListener('click', () => openWordbookPicker());

  if (!loading && !error && wordbooks.length) {
    const updateCount = () => {
      const boxes = [...modal.querySelectorAll('#wb-list input[type="checkbox"]')];
      const count = boxes.filter((b) => b.checked).length;
      const el = document.getElementById('wb-sel-cnt');
      if (el) el.textContent = String(count);
      const applyBtn = document.getElementById('wb-apply');
      if (applyBtn) applyBtn.disabled = count === 0;
      boxes.forEach((b) => b.closest('.wb-item')?.classList.toggle('checked', b.checked));
    };
    modal.querySelectorAll('#wb-list input[type="checkbox"]').forEach((cb) => cb.addEventListener('change', updateCount));
    document.getElementById('wb-sel-all')?.addEventListener('click', () => {
      modal.querySelectorAll('#wb-list input[type="checkbox"]').forEach((cb) => { cb.checked = true; });
      updateCount();
    });
    document.getElementById('wb-sel-none')?.addEventListener('click', () => {
      modal.querySelectorAll('#wb-list input[type="checkbox"]').forEach((cb) => { cb.checked = false; });
      updateCount();
    });
    document.getElementById('wb-apply')?.addEventListener('click', () => {
      const picked = [...modal.querySelectorAll('#wb-list input[type="checkbox"]:checked')].map((b) => b.value);
      if (!picked.length) { toast('최소 1개 이상의 단어장을 선택해 주세요.'); return; }
      S().settings.selectedWbIds = picked;
      S().settings.wbId = picked[0];
      store.save();
      closeWordbookPicker();
      toast(`🔄 선택한 단어장 ${picked.length}개 실시간 동기화 중…`);
      if (window.MemoraNative?.syncNaverWordbooks) {
        window.MemoraNative.syncNaverWordbooks(JSON.stringify(picked), true);
      } else {
        window.MemoraNative.syncNaverWordbook(picked[0], true);
      }
    });
    updateCount();
  }
}

function openWordbookPicker() {
  if (!hasNativeWordbookPicker()) {
    toast('안드로이드 앱(APK)에서 네이버 단어장 목록을 선택할 수 있습니다.');
    return;
  }
  store.save();
  renderWordbookPickerModal({ loading: true });
  window.MemoraNative.fetchNaverWordbooks(true);
}

async function syncWords(silent) {
  store.pullNativeIfNewer();

  // 안드로이드 앱: 네이버 단어장 API와 실시간 직접 동기화
  if (hasNativeNaverSync()) {
    const sel = getSelectedWbIds();
    if (!silent) {
      store.save();
      const loggedIn = isNativeNaverLoggedIn();
      toast(loggedIn ? '🔄 네이버 단어장 실시간 동기화 중…' : '🔐 네이버 로그인 후 실시간 동기화합니다');
      if (window.MemoraNative.syncNaverWordbooks) {
        window.MemoraNative.syncNaverWordbooks(JSON.stringify(sel), true);
      } else {
        window.MemoraNative.syncNaverWordbook(S().settings.wbId || '', true);
      }
      return 0;
    }
    // 앱 최초 실행(silent) 시: 단어가 비어있으면 내장 words.json 부트스트랩 + 로그인 상태면 자동 백그라운드 동기화
    let added = 0;
    if (!Object.keys(S().words).length) {
      try {
        const r = await fetch('./words.json?t=' + Date.now());
        if (r.ok) { const j = await r.json(); added += store.importWords(j.words || []); }
      } catch { /* ignore */ }
    }
    if (isNativeNaverLoggedIn()) {
      if (window.MemoraNative.syncNaverWordbooks) {
        window.MemoraNative.syncNaverWordbooks(JSON.stringify(sel), false);
      } else {
        window.MemoraNative.syncNaverWordbook(S().settings.wbId || '', false);
      }
    }
    return added;
  }

  let added = 0;
  try {
    const r = await fetch('./words.json?t=' + Date.now());
    if (r.ok) {
      const j = await r.json();
      added += store.importWords(j.words || []);
    }
  } catch { /* ignore local fetch error */ }
  if (!silent) {
    try {
      const r2 = await fetch(`${REMOTE_URL}/words.json?t=${Date.now()}`);
      if (r2.ok) {
        const j2 = await r2.json();
        added += store.importWords(j2.words || []);
      }
    } catch { /* offline or not deployed yet */ }
    toast(`📥 단어장 동기화 완료: 새 단어 ${added}개 (전체 ${Object.keys(S().words).length}개)`);
  }
  return added;
}
async function naverLogin(btn) {
  if (hasNativeNaverSync()) {
    await syncWords(false);
    return;
  }
  if (window.MemoraNative) {
    await syncWords(false);
    router();
    return;
  }
  btn.disabled = true; btn.innerHTML = '⏳ 브라우저 창에서 네이버 로그인 중…';
  toast('새 브라우저 창이 열립니다. 네이버에 로그인해 주세요.');
  try {
    const r = await fetch('/api/naver-import?wbId=' + encodeURIComponent(S().settings.wbId || ''));
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || j.log?.slice(-200));
    await syncWords();
  } catch (e) { toast('가져오기 실패: ' + e.message); console.error(e); }
  router();
}

// ---------- Home ----------
function home() {
  const activeList = store.activeWords();
  const total = activeList.length || Object.keys(S().words).length;
  if (!Object.keys(S().words).length) return onboarding();
  const nw = store.todaysNew();
  const d = store.dayRec();
  const due = store.dueReviews();
  const learnedNew = d.learned.length;
  const activeIdSet = new Set(activeList.map((w) => w.id));
  const activeCards = Object.entries(S().cards).filter(([id]) => activeIdSet.has(id));
  const mastered = activeCards.filter(([, c]) => c.S > 21).length;
  const fc = store.forecast();
  const next7 = [...Array(7)].map((_, i) => { const dt = addDays(today(), i); return { dt, n: fc[dt] || 0 }; });
  const max7 = Math.max(1, ...next7.map((x) => x.n));
  const pct = Math.round(((learnedNew + d.reviewed.length) / Math.max(1, nw.length + d.reviewed.length + due.length)) * 100);
  const naverLinked = isNativeNaverLoggedIn();
  const lastSyncTs = hasNativeNaverSync() ? Number(window.MemoraNative.getLastNaverSyncAt?.() || 0) : 0;
  const wbLabel = getActiveWordbookLabel();
  const syncSub = hasNativeNaverSync()
    ? (naverLinked
      ? ` · 🟢 ${wbLabel || '네이버 실시간 연동'}${lastSyncTs ? ` (${formatSyncTime(lastSyncTs)})` : ''}`
      : ' · 네이버 로그인 시 실시간 동기화')
    : '';
  const syncBtnLabel = hasNativeNaverSync()
    ? (naverLinked ? '🔄 실시간 동기화' : '🔐 네이버 로그인 연동')
    : '🔄 단어장 동기화';

  $view.innerHTML = `
  <div class="head"><div><h1>안녕하세요 👋 <span class="grad-text">오늘의 학습</span></h1>
    <p class="sub">${new Date().toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' })} · 인출 연습 + 간격 반복${syncSub}</p></div>
    <div class="row">
      ${hasNativeWordbookPicker() ? '<button class="btn" id="btn-pick-wb">📂 단어장 선택</button>' : ''}
      <button class="btn" id="btn-sync">${syncBtnLabel}</button>
      <a class="btn" href="${window.MemoraNative ? APK_URL : './Memora-debug.apk'}" download="Memora-debug.apk" target="_blank">📲 앱 ${window.MemoraNative ? '업데이트' : '받기'}</a>
    </div></div>

  <div class="glass cta">
    <div class="cta-header"><h2 style="margin-bottom:6px;font-size:22px">${d.done ? '🎉 오늘 목표 달성!' : '오늘 해야 할 학습'}</h2>
      <p class="sub" style="margin-bottom:14px;font-size:15px">${wbLabel ? `📗 ${esc(wbLabel)} · ` : ''}새 단어 ${learnedNew}/${nw.length} · 복습 남음 ${due.length}개</p>
      <div class="progress"><i style="width:${pct}%"></i></div></div>
    <div class="row">
      <a class="btn primary lg" id="btn-start-learn" href="#/learn">✨ 새 단어 ${nw.length - learnedNew}</a>
      <a class="btn lg" id="btn-start-review" href="#/review">🔁 복습 ${due.length}</a>
    </div>
  </div>

  <div class="grid g4" style="margin:20px 0">
    ${stat('🔥', '연속 학습', store.streak() + '일')}
    ${stat('📚', '선택 단어', total)}
    ${stat('🧠', '학습 중', activeCards.length)}
    ${stat('🏆', '장기 기억 (S>21일)', mastered)}
  </div>

  <div class="grid g2">
    <div class="glass card"><h2>📉 망각 곡선과 간격 반복</h2>${curveSVG()}
      <p class="sub" style="font-size:13px">회색: 복습 없이 망각되는 곡선 · 컬러: 기억이 90% 근처로 떨어질 때마다 복습하면 안정성(S)이 커져 곡선이 점점 완만해집니다 (FSRS).</p></div>
    <div class="glass card"><h2>🗓 7일 복습 예보</h2>
      <div style="display:flex;align-items:flex-end;gap:10px;height:180px;margin-top:10px">
      ${next7.map((x, i) => `<div style="flex:1;text-align:center"><div style="font-size:12px;color:var(--muted)">${x.n}</div>
        <div style="height:${(x.n / max7) * 130 + 4}px;background:var(--grad);border-radius:8px;margin:4px 0;opacity:${i ? 0.6 : 1}"></div>
        <div style="font-size:12px;color:var(--muted)">${i ? new Date(x.dt).toLocaleDateString('ko-KR', { weekday: 'short' }) : '오늘'}</div></div>`).join('')}
      </div></div>
  </div>`;
  document.getElementById('btn-pick-wb')?.addEventListener('click', openWordbookPicker);
  document.getElementById('btn-sync').onclick = async () => {
    await syncWords(false);
    if (!hasNativeNaverSync()) home();
  };
}
const stat = (ic, l, v) => `<div class="glass card stat"><div class="ic">${ic}</div><div class="v">${v}</div><div class="l">${l}</div></div>`;

function curveSVG() {
  const W = 460, H = 180, days = 30;
  const x = (t) => 30 + (t / days) * (W - 40), y = (r) => 10 + (1 - r) * (H - 30);
  let base = '', sr = '';
  for (let t = 0; t <= days; t += 0.25) base += `${t ? 'L' : 'M'}${x(t)},${y(retrievability(t, 1))}`;
  let S0 = 1, t0 = 0;
  const reviews = [];
  for (let t = 0; t <= days; t += 0.25) {
    let r = retrievability(t - t0, S0);
    if (r < 0.9 && t - t0 > 0.5) { reviews.push(t); t0 = t; S0 *= 2.6; r = 1; sr += `L${x(t)},${y(1)}`; }
    sr += `${t ? 'L' : 'M'}${x(t)},${y(r)}`;
  }
  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto">
    <defs><linearGradient id="lg" x1="0" x2="1"><stop offset="0" stop-color="hsl(258,90%,66%)"/><stop offset="1" stop-color="hsl(190,90%,55%)"/></linearGradient></defs>
    <line x1="30" x2="${W - 10}" y1="${y(0.9)}" y2="${y(0.9)}" stroke="rgba(255,255,255,.2)" stroke-dasharray="4 4"/>
    <text x="0" y="${y(0.9) + 4}" fill="#9aa0c3" font-size="10">90%</text><text x="0" y="${y(0) + 4}" fill="#9aa0c3" font-size="10">0%</text>
    <path d="${base}" fill="none" stroke="rgba(255,255,255,.25)" stroke-width="2"/>
    <path d="${sr}" fill="none" stroke="url(#lg)" stroke-width="3"/>
    ${reviews.map((t) => `<circle cx="${x(t)}" cy="${y(1)}" r="4" fill="hsl(320,85%,65%)"/>`).join('')}
    <text x="${W - 50}" y="${H - 2}" fill="#9aa0c3" font-size="10">${days}일</text></svg>`;
}

function onboarding() {
  $view.innerHTML = `<div class="glass empty" style="max-width:640px;margin:40px auto">
    <div class="big">📗</div><h1>네이버 단어장 연결</h1>
    <p class="sub" style="margin:12px 0 28px;line-height:1.7">버튼을 누르면 새 브라우저 창이 열립니다.<br/>네이버에 로그인하면 단어장 전체를 자동으로 가져옵니다. (로그인 세션은 이 컴퓨터에만 저장)</p>
    <div class="row"><button class="btn primary lg" id="btn-naver">🔐 네이버 로그인으로 가져오기</button>
    <button class="btn lg" id="btn-sync0">📥 이미 가져온 words.json 불러오기</button></div></div>`;
  document.getElementById('btn-naver').onclick = (e) => naverLogin(e.currentTarget);
  document.getElementById('btn-sync0').onclick = async () => { await syncWords(); router(); };
}

// ---------- Touch Swipe Helper ----------
function attachSwipe(el, { onLeft, onRight, minDelta = 40 }) {
  if (!el) return;
  let startX = 0, startY = 0, startTime = 0;
  el.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    startTime = Date.now();
  }, { passive: true });

  el.addEventListener('touchend', (e) => {
    if (!e.changedTouches || e.changedTouches.length !== 1) return;
    const dx = e.changedTouches[0].clientX - startX;
    const dy = e.changedTouches[0].clientY - startY;
    const dt = Date.now() - startTime;
    if (Math.abs(dx) >= minDelta && Math.abs(dx) > Math.abs(dy) * 1.2 && dt < 800) {
      if (dx < 0) onLeft?.();
      else onRight?.();
    }
  }, { passive: true });
}

// ---------- Insight panel ----------
function highlight(text, w) {
  const stem = w.word.split(' ')[0].slice(0, Math.max(3, w.word.length - 2));
  return esc(text).replace(new RegExp(`(\\b${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\w*)`, 'gi'), '<mark>$1</mark>');
}
/** 네이버 단어장 예문 (오프라인에서도 즉시 표시) */
function naverExamplesHTML(w) {
  if (!w.examples?.length) return '';
  return `<div><div class="tag">📗 단어장 예문</div>
    ${w.examples.map((e, i) => `<div class="ex"><button class="icon-btn" data-nsay="${i}" title="원어민 음성">🔊</button>
      <div><div class="en">${highlight(e.en, w)}</div>${e.ko ? `<div class="ko">${esc(e.ko)}</div>` : ''}</div></div>`).join('')}</div>`;
}
function bindNaverSay(el, w) {
  el.querySelectorAll('[data-nsay]').forEach((b) => (b.onclick = () => speak(w.examples[b.dataset.nsay].en)));
}
async function renderWordImage(slot, w, insight, opts = {}) {
  if (!slot || !slot.isConnected) return;
  const mode = S().settings.imageMode || 'auto';
  if (mode === 'off' && !opts.modeOverride) {
    slot.innerHTML = '';
    return;
  }
  slot.innerHTML = `<div class="word-img-card"><div class="word-img-skeleton"><span>🖼 단어 이미지 불러오는 중...</span></div></div>`;
  const res = await getWordImage(w, insight, opts);
  if (!slot.isConnected) return;

  if (res?.src) {
    const isAi = res.source === 'ai';
    slot.innerHTML = `
      <div class="word-img-card">
        <div class="word-img-wrap">
          <img src="${esc(res.src)}" alt="${esc(w.word)}" loading="lazy" />
        </div>
        <div class="word-img-bar">
          <span class="word-img-badge ${isAi ? 'ai' : 'search'}">${isAi ? '🎨 AI 생성' : '🔍 이미지 검색'}${res.credit ? ` · ${esc(res.credit)}` : ''}</span>
          <div class="word-img-actions">
            ${hasKey() ? `<button class="btn-mini" data-img-act="generate" title="AI로 새 이미지 생성">🎨 AI 생성</button>` : ''}
            <button class="btn-mini" data-img-act="search" title="웹 이미지로 검색">🔍 검색</button>
            <button class="btn-mini" data-img-act="refresh" title="다시 불러오기">🔄</button>
          </div>
        </div>
      </div>`;
    const imgEl = slot.querySelector('img');
    if (imgEl) {
      imgEl.onerror = () => {
        slot.querySelector('.word-img-wrap').innerHTML = '<div class="word-img-empty">이미지를 불러올 수 없습니다. 다른 이미지로 검색해 보세요.</div>';
      };
    }
  } else {
    slot.innerHTML = `
      <div class="word-img-card">
        <div class="word-img-empty">
          ${res?.error ? `⚠️ ${esc(res.error)}` : '연상 이미지를 찾지 못했습니다.'}
          <div class="row" style="margin-top:8px">
            ${hasKey() ? `<button class="btn-mini" data-img-act="generate">🎨 AI 이미지 생성</button>` : ''}
            <button class="btn-mini" data-img-act="search">🔍 이미지 검색</button>
          </div>
        </div>
      </div>`;
  }

  slot.querySelectorAll('[data-img-act]').forEach((btn) => {
    btn.onclick = () => {
      const act = btn.dataset.imgAct;
      if (act === 'generate') renderWordImage(slot, w, insight, { forceRefresh: true, modeOverride: 'generate' });
      else if (act === 'search') renderWordImage(slot, w, insight, { forceRefresh: true, modeOverride: 'search' });
      else renderWordImage(slot, w, insight, { forceRefresh: true });
    };
  });
}

async function renderInsight(el, w) {
  const naver = naverExamplesHTML(w);
  const imgEnabled = (S().settings.imageMode || 'auto') !== 'off';
  el.innerHTML = (imgEnabled ? '<div id="word-img-slot"></div>' : '') + naver + '<div id="ai-box"><div class="skeleton"></div><div class="skeleton" style="width:80%"></div></div>';
  bindNaverSay(el, w);
  const ai = await wordInsight(w);
  if (!el.isConnected) return;
  // 네이버 예문이 있으면 사전 대체 예문은 생략, AI 예문은 함께 표시
  const showAiEx = ai.examples?.length && (ai.source === 'ai' || !w.examples?.length);
  el.innerHTML = (imgEnabled ? '<div id="word-img-slot"></div>' : '') + naver + `
    ${showAiEx ? `<div><div class="tag">${ai.source === 'ai' ? '🤖 AI 예문 · 연어 청크' : '📖 사전 예문'}</div>
      ${ai.examples.map((e, i) => `<div class="ex"><button class="icon-btn" data-say="${i}" title="원어민 음성">🔊</button>
        <div><div class="en">${highlight(e.en, w)}</div>${e.ko ? `<div class="ko">${esc(e.ko)}</div>` : ''}</div></div>`).join('')}</div>` : ''}
    ${ai.collocations?.length ? `<div><div class="tag">🔗 자주 쓰는 연어</div><div class="chips">${ai.collocations.map((c) => `<span class="chip">${esc(c)}</span>`).join('')}</div></div>` : ''}
    ${ai.etymology ? `<div class="note"><b>🌱 어원</b><br/>${esc(ai.etymology)}</div>` : ''}
    ${ai.imagery ? `<div class="note" style="border-color:var(--p2);background:hsla(190,90%,55%,.08)"><b>🖼 이미지로 떠올리기</b><br/>${esc(ai.imagery)}</div>` : ''}
    ${ai.mnemonic ? `<div class="note" style="border-color:var(--warn);background:hsla(38,95%,60%,.08)"><b>💡 연상법</b><br/>${esc(ai.mnemonic)}</div>` : ''}
    ${ai.synonyms?.length ? `<div><div class="tag">≈ 유의어</div><div class="chips">${ai.synonyms.map((c) => `<span class="chip" style="background:hsla(258,90%,66%,.12);border-color:hsla(258,90%,66%,.3)">${esc(c)}</span>`).join('')}</div></div>` : ''}`;
  bindNaverSay(el, w);
  el.querySelectorAll('[data-say]').forEach((b) => (b.onclick = () => speak(ai.examples[b.dataset.say].en)));
  if (ai.audio) w._audio = ai.audio;
  if (imgEnabled) {
    renderWordImage(el.querySelector('#word-img-slot'), w, ai);
  }
}

// ---------- Learn (새 단어 학습: 뜻·단어장 예문 확인 후 ✓ 체크 또는 🔁 복습으로 넘기기) ----------
let learnIdx = 0;
function learn() {
  const allToday = store.todaysNew();
  if (!allToday.length) {
    return doneScreen('학습할 단어가 단어장에 없습니다.', '단어장 보러 가기', '#/words');
  }

  // 처음에 아직 안 외운 첫 단어로 이동
  const unlearnedIdx = allToday.findIndex((w) => !store.dayRec().learned.includes(w.id));
  if (unlearnedIdx !== -1) {
    learnIdx = unlearnedIdx;
  } else if (learnIdx >= allToday.length) {
    learnIdx = 0;
  }

  // 모두 완료된 경우
  if (unlearnedIdx === -1) {
    const dueCount = store.dueReviews().length;
    return dueCount
      ? doneScreen(`오늘의 새 단어를 모두 확인했어요! (복습할 단어 ${dueCount}개)`, `🔁 복습하러 가기 (${dueCount}개)`, '#/review')
      : doneScreen('오늘의 새 단어와 복습을 모두 마쳤어요! 🎉', '📅 달력 보기', '#/calendar');
  }

  function renderCard(dir = '') {
    if (learnIdx < 0) learnIdx = 0;
    if (learnIdx >= allToday.length) {
      const leftWords = allToday.filter((w) => !store.dayRec().learned.includes(w.id));
      if (!leftWords.length) {
        const dueCount = store.dueReviews().length;
        return dueCount
          ? doneScreen(`오늘의 새 단어를 모두 확인했어요! (복습할 단어 ${dueCount}개)`, `🔁 복습하러 가기 (${dueCount}개)`, '#/review')
          : doneScreen('오늘의 새 단어와 복습을 모두 마쳤어요! 🎉', '📅 달력 보기', '#/calendar');
      }
      learnIdx = allToday.findIndex((w) => !store.dayRec().learned.includes(w.id));
    }

    const w = allToday[learnIdx];
    const isLearned = store.dayRec().learned.includes(w.id);
    const pronClean = (w.pron || '').replace(/^\[|\]$/g, '');
    const slideClass = dir === 'left' ? 'slide-left' : dir === 'right' ? 'slide-right' : '';

    $view.innerHTML = `<div class="study">
      ${studyHead('✨ 오늘의 새 단어', `${learnIdx + 1} / ${allToday.length} · 좌우 스와이프로 단어 이동`, ((learnIdx + 1) / Math.max(1, allToday.length)) * 100)}
      <div class="swipe-hint">
        <button class="btn" id="btn-prev" ${learnIdx === 0 ? 'disabled style="opacity:0.35"' : ''}>‹ 이전 단어</button>
        <span>👈 좌우 스와이프로 이동 👉</span>
        <button class="btn" id="btn-next" ${learnIdx === allToday.length - 1 ? 'disabled style="opacity:0.35"' : ''}>다음 단어 ›</button>
      </div>
      <div class="glass flash ${slideClass}" id="flash-card">
        <div class="row">
          <div class="word">${esc(w.word)} ${isLearned ? '<span style="font-size:15px;color:var(--ok);font-weight:600">✓ 외움</span>' : ''}</div>
          <button class="icon-btn" id="btn-say" title="단어 발음">🔊</button>
        </div>
        ${pronClean || w.part ? `<div class="pron">${pronClean ? `[${esc(pronClean)}]` : ''} ${esc(w.part || '')}</div>` : ''}
        <div class="meaning">${esc(w.meaning)}</div>
        <div class="insight" id="insight"></div>
        <div class="marks" style="margin-top:14px">
          <button class="m-no" id="btn-to-review">🔁 복습으로 넘기기<small>모르는 단어 · 복습 탭에 추가</small></button>
          <button class="m-yes" id="btn-check">✅ 외웠어요<small>체크하고 다음 단어</small></button>
        </div>
        <div class="row" style="margin-top:8px">
          <button class="btn" id="btn-shadow">🎧 3회 반복 듣기</button>
        </div>
        <details style="text-align:left"><summary style="cursor:pointer;color:var(--muted)">✍️ 나만의 문장 만들기 (선택)</summary>
          <div style="display:flex;gap:8px;margin-top:10px"><input id="my-sent" placeholder="${esc(w.word)}를 넣어 영어 문장을 써보세요"/><button class="btn" id="btn-fb">확인</button></div>
          <div id="fb" style="margin-top:10px"></div></details>
      </div></div>`;

    const say = () => speak(w.word, { audio: w._audio });
    say();
    renderInsight(document.getElementById('insight'), w);
    document.getElementById('btn-say').onclick = say;
    document.getElementById('btn-shadow').onclick = async () => {
      for (let k = 0; k < 3; k++) {
        await speak(w.word, { rate: 0.85 });
        await new Promise((r) => setTimeout(r, 1200));
      }
    };
    document.getElementById('btn-fb').onclick = () => writeFeedback(w);

    const goNext = () => {
      if (learnIdx < allToday.length - 1) {
        learnIdx++;
        renderCard('left');
      } else {
        const leftWords = allToday.filter((x) => !store.dayRec().learned.includes(x.id));
        if (!leftWords.length) {
          const dueCount = store.dueReviews().length;
          return dueCount
            ? doneScreen(`오늘의 새 단어를 모두 확인했어요! (복습할 단어 ${dueCount}개)`, `🔁 복습하러 가기 (${dueCount}개)`, '#/review')
            : doneScreen('오늘의 새 단어와 복습을 모두 마쳤어요! 🎉', '📅 달력 보기', '#/calendar');
        } else {
          toast(`아직 체크하지 않은 단어가 ${leftWords.length}개 있습니다.`);
          learnIdx = allToday.findIndex((x) => !store.dayRec().learned.includes(x.id));
          renderCard('left');
        }
      }
    };

    const goPrev = () => {
      if (learnIdx > 0) {
        learnIdx--;
        renderCard('right');
      } else {
        toast('첫 번째 단어입니다');
      }
    };

    document.getElementById('btn-prev').onclick = goPrev;
    document.getElementById('btn-next').onclick = goNext;

    const handle = (known) => {
      const c = store.mark(w.id, known, 'new');
      toast(known ? `✅ 외움 체크! (${c.interval}일 뒤 복습)` : '🔁 복습할 단어 목록으로 넘겼어요');
      goNext();
    };
    document.getElementById('btn-to-review').onclick = () => handle(false);
    document.getElementById('btn-check').onclick = () => handle(true);

    attachSwipe(document.getElementById('flash-card'), {
      onLeft: () => goNext(),
      onRight: () => goPrev(),
    });

    onKey((e) => {
      if (e.code === 'Space' || e.key === 'Enter') { e.preventDefault(); handle(true); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); goNext(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); goPrev(); }
      else if (e.key === 'x') { e.preventDefault(); handle(false); }
    });
  }

  renderCard();
}

async function writeFeedback(w) {
  const v = document.getElementById('my-sent').value.trim(); const fb = document.getElementById('fb');
  if (!v) return;
  if (!hasKey()) { fb.innerHTML = '<p class="sub">AI 피드백은 Gemini API 키가 필요합니다. 직접 소리 내어 읽어보는 것만으로도 효과가 있어요!</p>'; return; }
  fb.innerHTML = '<div class="skeleton"></div>';
  try {
    const r = await feedback(w.word, v);
    fb.innerHTML = `<div class="note" style="border-color:${r.ok ? 'var(--ok)' : 'var(--warn)'}">${r.ok ? '✅' : '✏️'} ${esc(r.comment)}<br/><b>${esc(r.corrected)}</b></div>`;
  } catch (e) { fb.textContent = '오류: ' + e.message; }
}

// ---------- Review ----------
function review() {
  const due = store.dueReviews();
  if (!due.length) {
    const nLeft = store.todaysNew().filter((w) => !store.dayRec().learned.includes(w.id)).length;
    return nLeft ? doneScreen('복습할 단어가 없어요.', `새 단어 ${nLeft}개 학습하기`, '#/learn') : doneScreen('오늘의 복습 완료! 기억이 단단해지고 있어요.', '달력 보기', '#/calendar');
  }
  quiz(due, 'review', (st) => reviewSummary(st), '🔁 복습');
}

function reviewSummary({ known, unknown }) {
  const left = store.dueReviews().length;
  if (!left) return review();
  $view.innerHTML = `<div class="glass empty" style="max-width:600px;margin:40px auto"><div class="big">📝</div>
    <h1>✓ ${known}개 외움 · ✗ ${unknown}개 다시 복습</h1>
    <p class="sub" style="margin:12px 0 24px">모르는 단어 ${left}개가 복습 목록에 남아 있어요. 조금 쉬었다가 다시 떠올려 보면 더 오래 기억됩니다.</p>
    <div class="row"><button class="btn primary lg" id="btn-again">🔁 남은 ${left}개 복습하기</button><a class="btn lg" href="#/">홈으로</a></div></div>`;
  document.getElementById('btn-again').onclick = review;
}

/** 공통 인출 퀴즈: 뜻을 떠올린 뒤 확인 → ✓ 외웠어요 / ✗ 몰라요(복습 목록으로) */
async function quiz(queue, kind, onFinish, title) {
  const total = queue.length;
  let curIdx = 0;
  const history = {};
  const visualEnabled = (S().settings.imageMode || 'auto') !== 'off' && S().settings.visualQuiz !== false;
  const cachedImgs = new Map();
  if (visualEnabled) {
    await Promise.all(queue.map(async (w) => {
      const img = await getCachedImage(w.word);
      if (img?.src) cachedImgs.set(w.word.toLowerCase(), img);
    }));
  }

  const renderCard = (dir = '') => {
    if (curIdx < 0) curIdx = 0;
    if (curIdx >= total) {
      store.checkDone();
      const knownCount = Object.values(history).filter((h) => h.known).length;
      const unknownCount = Object.values(history).filter((h) => !h.known).length;
      toast(store.dayRec().done ? '🎉 오늘 목표 달성! 달력에 체크되었어요.' : unknownCount ? `✗ ${unknownCount}개는 복습 목록으로 넘겼어요` : '👍 모두 외웠어요!');
      return onFinish({ known: knownCount, unknown: unknownCount });
    }

    const w = queue[curIdx];
    const card = S().cards[w.id];
    const cachedImg = cachedImgs.get(w.word.toLowerCase());
    let mode = 'recall';
    if (kind === 'review' && card?.reps >= 2 && Math.random() < 0.25) mode = 'spell';
    else if (kind === 'review' && cachedImg && Math.random() < 0.35) mode = 'visual';
    let revealed = !!history[w.id];
    const slideClass = dir === 'left' ? 'slide-left' : dir === 'right' ? 'slide-right' : '';

    const modeHint = mode === 'spell'
      ? '뜻을 보고 영어 철자를 입력해 보세요'
      : mode === 'visual'
        ? '이미지를 보고 영어 단어와 뜻을 떠올려 보세요'
        : '뜻을 먼저 떠올린 뒤 확인하세요';

    $view.innerHTML = `<div class="study">
      ${studyHead(title, `${curIdx + 1}/${total} · ${modeHint}`, ((curIdx + 1) / total) * 100)}
      <div class="swipe-hint">
        <button class="btn" id="btn-quiz-prev" ${curIdx === 0 ? 'disabled style="opacity:0.35"' : ''}>‹ 이전 단어</button>
        <span>👈 좌우 스와이프로 이동 👉</span>
        <button class="btn" id="btn-quiz-next" ${curIdx === total - 1 ? 'disabled style="opacity:0.35"' : ''}>다음 단어 ›</button>
      </div>
      <div class="glass flash ${slideClass}" id="flash-quiz">
        ${mode === 'spell'
          ? `<div class="meaning" style="font-size:28px">${esc(w.meaning)}</div>
             <input id="spell" placeholder="영어 단어를 입력하세요" autocomplete="off" autocapitalize="off" style="text-align:center;font-size:22px;max-width:400px;margin:0 auto"/>`
          : mode === 'visual'
            ? `<div class="word-img-card"><div class="word-img-wrap"><img src="${esc(cachedImg.src)}" alt="연상 이미지"/></div></div>`
            : `<div class="row"><div class="word">${esc(w.word)}</div><button class="icon-btn" id="btn-say">🔊</button></div>
               ${w.pron ? `<div class="pron">${esc(w.pron)}</div>` : ''}`}
        <div id="answer">${revealed ? '' : `<div class="hidden-box">${mode === 'visual' ? '🖼 이 이미지가 뜻하는 영어 단어는 무엇일까요?' : '🤔 뜻을 머릿속으로 먼저 떠올려 보세요'}</div>`}</div>
        <div id="hint-img-box"></div>
        <div id="actions" class="row">
          ${revealed ? '' : `${mode === 'recall' && (S().settings.imageMode || 'auto') !== 'off' ? '<button class="btn" id="btn-img-hint">🖼 이미지 힌트</button>' : ''}<button class="btn primary lg" id="btn-reveal">정답 확인 <span class="kbd">Space</span></button>`}
        </div>
      </div></div>`;

    const say = () => speak(w.word, { audio: w._audio });
    if (mode === 'recall') {
      say();
      document.getElementById('btn-say').onclick = say;
    } else if (mode === 'spell') {
      setTimeout(() => document.getElementById('spell')?.focus(), 50);
    }

    const btnHint = document.getElementById('btn-img-hint');
    if (btnHint) {
      btnHint.onclick = async () => {
        btnHint.disabled = true;
        const box = document.getElementById('hint-img-box');
        const ai = S().ai[w.word] || null;
        await renderWordImage(box, w, ai);
      };
    }

    const goNext = () => {
      if (curIdx < total - 1) {
        curIdx++;
        renderCard('left');
      } else {
        curIdx++;
        renderCard('left');
      }
    };

    const goPrev = () => {
      if (curIdx > 0) {
        curIdx--;
        renderCard('right');
      } else {
        toast('첫 번째 단어입니다');
      }
    };

    document.getElementById('btn-quiz-prev').onclick = goPrev;
    document.getElementById('btn-quiz-next').onclick = goNext;

    const reveal = () => {
      if (revealed) return;
      revealed = true;
      let correct = null;
      if (mode === 'spell') {
        const v = document.getElementById('spell').value.trim().toLowerCase();
        correct = v === w.word.toLowerCase();
        document.getElementById('spell').style.borderColor = correct ? 'var(--ok)' : 'var(--bad)';
        speak(w.word);
      } else if (mode === 'visual') {
        say();
      }
      const hintBox = document.getElementById('hint-img-box');
      if (hintBox) hintBox.innerHTML = '';
      document.getElementById('answer').innerHTML = `
        ${mode === 'spell' || mode === 'visual' ? `<div class="row"><div class="word" style="font-size:40px">${esc(w.word)}</div>${mode === 'visual' ? '<button class="icon-btn" id="btn-say-rev">🔊</button>' : ''}</div><div class="meaning" style="font-size:18px">${esc(w.meaning)}</div>` : `<div class="meaning" style="font-size:26px">${esc(w.meaning)}</div>`}
        <div class="insight" id="insight" style="margin-top:14px"></div>`;
      if (mode === 'visual') document.getElementById('btn-say-rev')?.addEventListener('click', say);
      renderInsight(document.getElementById('insight'), w);
      document.getElementById('actions').innerHTML = `<div class="marks">
        <button class="m-no" id="btn-no">✗ 몰라요<small>복습 목록으로</small></button>
        <button class="m-yes" id="btn-yes" ${correct === true ? 'style="outline:3px solid var(--ok)"' : ''}>✓ 외웠어요<small>다음 단어</small></button></div>`;
      document.getElementById('btn-no').onclick = () => mark(false);
      document.getElementById('btn-yes').onclick = () => mark(true);
    };

    if (revealed) reveal();

    const mark = (ok) => {
      history[w.id] = { known: ok };
      const c = store.mark(w.id, ok, kind);
      if (ok) { toast(`✓ ${c.interval}일 뒤 복습 (${c.due})`); }
      else { toast('✗ 복습 목록에 추가했어요'); }
      goNext();
    };

    const btnRev = document.getElementById('btn-reveal');
    if (btnRev) btnRev.onclick = reveal;
    const sp = document.getElementById('spell');
    if (sp) sp.onkeydown = (e) => { if (e.key === 'Enter') reveal(); };

    attachSwipe(document.getElementById('flash-quiz'), {
      onLeft: () => {
        if (!revealed) reveal();
        else goNext();
      },
      onRight: () => goPrev(),
    });

    onKey((e) => {
      if (e.code === 'Space' && !revealed) { e.preventDefault(); reveal(); }
      else if (revealed && (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === 'o')) mark(true);
      else if (revealed && (e.key === 'ArrowLeft' || e.key === 'x')) mark(false);
      else if (!revealed && e.key === 'ArrowLeft') goPrev();
      else if (!revealed && e.key === 'ArrowRight') goNext();
    });
  };

  renderCard();
}

const studyHead = (t, s, p) => `<div class="head" style="margin-bottom:16px"><div><h1 style="font-size:26px">${t}</h1><p class="sub">${s}</p></div>
  <a class="btn" href="#/">✕ 나가기</a></div><div class="progress" style="margin-bottom:20px"><i style="width:${p}%"></i></div>`;
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
function doneScreen(msg, label, href) {
  $view.innerHTML = `<div class="glass empty" style="max-width:600px;margin:40px auto"><div class="big">🎉</div><h1>${msg}</h1>
    <p class="sub" style="margin:12px 0 24px">오늘 학습한 단어를 나만의 문장으로 말해 보거나, 영어 글에서 다시 찾아보면 기억이 더 오래갑니다.</p>
    <div class="row"><a class="btn primary lg" href="${href}">${label}</a><a class="btn lg" href="#/">홈으로</a></div></div>`;
}

// ---------- Calendar ----------
let calCursor = new Date(); let calSel = today();
function calendar() {
  const y = calCursor.getFullYear(), m = calCursor.getMonth();
  const first = new Date(y, m, 1), start = new Date(y, m, 1 - first.getDay());
  const fc = store.forecast(); const t = today();
  const cells = [...Array(42)].map((_, i) => {
    const dt = new Date(start); dt.setDate(start.getDate() + i);
    const iso = store.today(dt); const rec = S().days[iso];
    const cnt = rec ? rec.learned.length + rec.reviewed.length : 0;
    const cls = ['cal-day', dt.getMonth() !== m && 'other', iso === t && 'today', rec?.done ? 'done' : cnt && 'partial', iso === calSel && 'sel'].filter(Boolean).join(' ');
    const meta = iso > t ? (fc[iso] ? `복습 ${fc[iso]}` : '') : rec && cnt ? `새 ${rec.learned.length} · 복 ${rec.reviewed.length}` : '';
    return `<div class="${cls}" data-d="${iso}" id="cal-${iso}"><span class="n">${dt.getDate()}</span>${rec?.done ? '<span class="chk">✅</span>' : ''}<span class="meta">${meta}</span></div>`;
  }).join('');
  const monthDone = Object.entries(S().days).filter(([d, r]) => d.startsWith(`${y}-${String(m + 1).padStart(2, '0')}`) && r.done).length;

  $view.innerHTML = `<div class="head"><div><h1>📅 학습 달력</h1><p class="sub">이번 달 목표 달성 ${monthDone}일 · 연속 ${store.streak()}일 🔥</p></div>
    <div class="row"><button class="btn" id="cal-prev">‹</button><b style="min-width:120px;text-align:center">${y}년 ${m + 1}월</b><button class="btn" id="cal-next">›</button></div></div>
    <div class="grid g2"><div class="glass card"><div class="cal-grid">${'일월화수목금토'.split('').map((d) => `<div class="cal-dow">${d}</div>`).join('')}${cells}</div>
      <p class="sub" style="font-size:13px;margin-top:14px">✅ 오늘의 새 단어 + 복습을 모두 끝낸 날 · 🟧 일부 학습 · 미래 날짜는 예정 복습량</p></div>
    <div class="glass card" id="day-detail"></div></div>`;
  document.getElementById('cal-prev').onclick = () => { calCursor = new Date(y, m - 1, 1); calendar(); };
  document.getElementById('cal-next').onclick = () => { calCursor = new Date(y, m + 1, 1); calendar(); };
  document.querySelectorAll('.cal-day').forEach((c) => (c.onclick = () => { calSel = c.dataset.d; calendar(); }));
  dayDetail(calSel);
}
function dayDetail(iso) {
  const el = document.getElementById('day-detail'); const rec = S().days[iso]; const t = today();
  const W = S().words;
  const list = (ids) => ids.map((id) => W[id]).filter(Boolean).map((w) => `<tr><td><b>${esc(w.word)}</b> <button class="icon-btn" style="width:30px;height:30px;font-size:13px" data-say="${esc(w.word)}">🔊</button></td><td>${esc(w.meaning)}</td></tr>`).join('');
  let html = `<h2>${new Date(iso + 'T12:00').toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short' })} ${rec?.done ? '✅' : ''}</h2>`;
  if (iso > t) {
    const ids = Object.entries(S().cards).filter(([, c]) => c.due === iso).map(([id]) => id);
    html += ids.length ? `<p class="sub">예정 복습 ${ids.length}개</p><table>${list(ids)}</table>` : '<p class="sub">예정된 복습이 없습니다.</p>';
  } else if (rec && (rec.learned.length || rec.reviewed.length)) {
    html += `<div class="tag" style="margin-top:8px">새로 외운 단어 ${rec.learned.length}</div><table>${list(rec.learned)}</table>
      <div class="tag" style="margin-top:18px">복습한 단어 ${rec.reviewed.length}</div><table>${list(rec.reviewed)}</table>`;
  } else html += '<p class="sub">학습 기록이 없습니다.</p>';
  el.innerHTML = `<div style="max-height:560px;overflow:auto">${html}</div>`;
  el.querySelectorAll('[data-say]').forEach((b) => (b.onclick = () => speak(b.dataset.say)));
}

// ---------- Words ----------
function words() {
  const all = store.activeWords().sort((a, b) => a.order - b.order);
  const wbLabel = getActiveWordbookLabel();
  const render = (q = '') => {
    const rows = all.filter((w) => !q || w.word.toLowerCase().includes(q) || w.meaning?.includes(q)).slice(0, 2000).map((w) => {
      const c = S().cards[w.id];
      const st = !c ? '<span class="pill new">새 단어</span>' : c.S > 21 ? '<span class="pill master">장기 기억</span>' : '<span class="pill learn">학습 중</span>';
      const r = c ? Math.round(retrievability((Date.now() - c.last) / 86400000, c.S) * 100) + '%' : '-';
      const ex = w.examples?.[0];
      const exHTML = ex ? `<div class="wl-ex">${highlight(ex.en, w)}${ex.ko ? `<span>${esc(ex.ko)}</span>` : ''}</div>` : '';
      return `<tr><td><b>${esc(w.word)}</b></td><td>${esc(w.meaning)}${exHTML}</td><td>${st}</td><td>${r}</td><td>${c?.due || '-'}</td><td><button class="icon-btn" style="width:32px;height:32px;font-size:14px" data-say="${esc(w.word)}">🔊</button></td></tr>`;
    }).join('');
    document.getElementById('tbody').innerHTML = rows;
    document.querySelectorAll('[data-say]').forEach((b) => (b.onclick = () => speak(b.dataset.say)));
  };
  $view.innerHTML = `<div class="head"><div><h1>📚 단어장</h1><p class="sub">${wbLabel ? `📗 ${esc(wbLabel)} · ` : ''}${all.length}개 · R = 현재 기억 확률(FSRS)</p></div>
    <div class="row"><input id="q" placeholder="🔍 검색" style="width:200px"/>${hasNativeWordbookPicker() ? '<button class="btn" id="btn-pick-wb2">📂 단어장 선택</button>' : ''}<button class="btn primary" id="btn-naver2">${hasNativeNaverSync() && isNativeNaverLoggedIn() ? '🔄 실시간 동기화' : '🔐 네이버에서 가져오기'}</button></div></div>
    <div class="glass card" style="overflow:auto"><table><thead><tr><th>단어</th><th>뜻</th><th>상태</th><th>R</th><th>다음 복습</th><th></th></tr></thead><tbody id="tbody"></tbody></table></div>`;
  render();
  document.getElementById('q').oninput = (e) => render(e.target.value.trim().toLowerCase());
  document.getElementById('btn-pick-wb2')?.addEventListener('click', openWordbookPicker);
  document.getElementById('btn-naver2').onclick = (e) => naverLogin(e.currentTarget);
}

// ---------- Settings ----------
function settings() {
  const s = S().settings;
  const naverNative = hasNativeNaverSync();
  const naverLinked = isNativeNaverLoggedIn();
  const lastSyncTs = naverNative ? Number(window.MemoraNative.getLastNaverSyncAt?.() || 0) : 0;
  const wbLabel = getActiveWordbookLabel();
  $view.innerHTML = `<div class="head"><div><h1>⚙️ 설정</h1></div></div>
  <div class="grid g2"><div class="glass card">
    <div class="field"><label>하루 새 단어 수</label><input type="number" id="set-daily" min="5" max="100" value="${s.daily}"/></div>
    <div class="field"><label>목표 기억률 (FSRS desired retention): <b id="ret-v">${Math.round(s.retention * 100)}%</b></label>
      <input type="range" id="set-ret" min="0.8" max="0.97" step="0.01" value="${s.retention}"/><small>연구 권장값 90%. 높일수록 복습이 잦아집니다.</small></div>
    <div class="field">
      <label>Google API 키 (Credit · AI 예문 & 이미지)</label>
      <div style="display:flex;gap:8px;align-items:center">
        <input type="password" id="set-key" value="${esc(s.apiKey)}" placeholder="AIza..."/>
        <button class="btn" id="btn-test-key" type="button" style="white-space:nowrap">🔍 키 테스트</button>
      </div>
      <div id="key-test-msg" class="sub" style="font-size:13px;display:none"></div>
      <small><a href="https://aistudio.google.com/apikey" target="_blank" style="color:var(--p2)">Google AI Studio</a>에서 API 키를 발급·등록하세요 (Google Cloud Billing/Credit 연결 키 사용 시 AI 이미지 생성 지원 · 기기에만 저장).</small>
    </div>
    <div class="field">
      <label>단어 이미지 암기 방식</label>
      <select id="set-img-mode">
        <option value="auto" ${(s.imageMode || 'auto') === 'auto' ? 'selected' : ''}>자동 (AI 이미지 생성 우선 → 실패 시 검색)</option>
        <option value="generate" ${s.imageMode === 'generate' ? 'selected' : ''}>AI 이미지 생성 (Google API Credit 사용)</option>
        <option value="search" ${s.imageMode === 'search' ? 'selected' : ''}>이미지 검색 (Wikimedia / Google 검색)</option>
        <option value="off" ${s.imageMode === 'off' ? 'selected' : ''}>사용 안 함</option>
      </select>
      <label style="display:flex;align-items:center;gap:8px;margin-top:6px;font-weight:400;font-size:14px;cursor:pointer">
        <input type="checkbox" id="set-visual-quiz" style="width:18px;height:18px;accent-color:var(--p1)" ${s.visualQuiz !== false ? 'checked' : ''}/>
        복습 시 이미지를 보고 단어·뜻 떠올리기 문제 출제
      </label>
    </div>
    <div class="field">
      <label>Google Custom Search ID (선택 · 이미지 검색용)</label>
      <input id="set-cx" value="${esc(s.searchCx || '')}" placeholder="비워두면 무료 Wikimedia Commons 이미지 검색 사용"/>
    </div>
    <div class="field"><label>원어민 음성</label><select id="set-voice"><option value="">자동 (en-US)</option>${listVoices().map((v) => `<option ${v.name === s.voice ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}</select></div>
    <div class="field"><label>음성 속도: <b id="rate-v">${s.rate}</b></label><input type="range" id="set-rate" min="0.6" max="1.2" step="0.05" value="${s.rate}"/></div>
    <div class="field"><label>네이버 단어장 ID (wbId)</label><input id="set-wb" value="${esc(s.wbId || 'b06ed90bdee3585aaa75cb03db86beff')}"/></div>
    <div class="row" style="justify-content:flex-start"><button class="btn primary" id="btn-save">저장</button><button class="btn" id="btn-test-voice">🔊 음성 테스트</button></div>
  </div>
  <div class="glass card">
    ${naverNative ? `<h2>📗 네이버 단어장 실시간 동기화</h2>
    <p class="sub" style="font-size:14px;line-height:1.6;margin-bottom:12px">
      ${naverLinked
        ? `🟢 <b>실시간 연동 중</b>${lastSyncTs ? ` (마지막 동기화: ${new Date(lastSyncTs).toLocaleString('ko-KR')})` : ''}${wbLabel ? `<br/>선택된 단어장: <b>${esc(wbLabel)}</b>` : ''}<br/>원하는 단어장(expression, tiger rising, IELTS_word 등)을 자유롭게 선택해 동기화할 수 있습니다.`
        : '⚪ <b>로그인 필요</b><br/>최초 1회 네이버에 로그인하면 내 영어 단어장 목록을 불러와 원하는 단어장을 선택해 실시간 동기화합니다.'}
    </p>
    <div class="row" style="justify-content:flex-start;margin-bottom:20px">
      ${hasNativeWordbookPicker() ? '<button class="btn primary" id="btn-naver-pick-wb">📂 동기화할 단어장 선택</button>' : ''}
      <button class="btn ${hasNativeWordbookPicker() ? '' : 'primary'}" id="btn-naver-sync-now">${naverLinked ? '🔄 지금 동기화' : '🔐 네이버 로그인'}</button>
      ${naverLinked ? '<button class="btn" id="btn-naver-relogin">계정 전환</button><button class="btn" id="btn-naver-logout" style="color:var(--bad)">로그아웃</button>' : ''}
    </div>` : ''}
    <h2>📱 안드로이드 홈 화면 위젯</h2>
    <p class="sub" style="font-size:14px;line-height:1.6;margin-bottom:12px">홈 화면에서 바로 오늘의 단어·복습 단어를 확인하고, <b>뜻 보기(인출 연습) → ✓ 외웠어요 / ✗ 몰라요 · 단어장 예문 · 원어민 발음(🔊)</b>을 실행할 수 있습니다. 위젯에서 평가한 기록은 앱과 달력에 즉시 연동됩니다.</p>
    <div class="row" style="justify-content:flex-start;margin-bottom:20px">
      <button class="btn primary" id="btn-pin-widget">📌 홈 화면에 위젯 추가</button>
      <button class="btn" id="btn-refresh-widget">🔄 위젯 즉시 새로고침</button>
      <a class="btn" href="${window.MemoraNative ? APK_URL : './Memora-debug.apk'}" download="Memora-debug.apk" target="_blank">📲 최신 위젯 APK 다운로드</a>
    </div>
    <h2>데이터</h2>
    <div class="row" style="justify-content:flex-start"><button class="btn" id="btn-export">💾 백업 내보내기</button><label class="btn" for="imp">📂 백업 불러오기</label><input type="file" id="imp" accept=".json" hidden/><button class="btn" id="btn-clear-img-cache">🗑 이미지 캐시 비우기</button></div>
    <button class="btn" id="btn-reset" style="margin-top:14px;color:var(--bad)">학습 기록 초기화</button>
    <h2 style="margin-top:28px">🔬 적용된 연구 원리</h2>
    <ul class="sub" style="line-height:1.9;padding-left:18px;font-size:14px">
      <li>FSRS-5 (DSR 모델) 간격 반복 — 목표 기억률 도달 시점에 복습</li>
      <li>인출 연습 — 정답 확인 전 백지 회상 → ✓ 외웠어요 / ✗ 몰라요(복습 목록으로)</li>
      <li>바람직한 어려움 — 힌트 차단, 영↔한 인터리빙, 철자 생성</li>
      <li>처리 깊이 · 어휘적 접근 — AI 연어 청크 예문, 어원, 유의어</li>
      <li>이중 부호화 — 원어민 음성, 이미지 연상, 섀도잉</li>
      <li>출력 가설 — 나만의 문장 작성 + AI 피드백</li></ul></div></div>`;
  const $ = (id) => document.getElementById(id);
  $('set-ret').oninput = (e) => ($('ret-v').textContent = Math.round(e.target.value * 100) + '%');
  $('set-rate').oninput = (e) => ($('rate-v').textContent = e.target.value);
  $('btn-save').onclick = () => {
    Object.assign(s, {
      daily: +$('set-daily').value || 20,
      retention: +$('set-ret').value,
      apiKey: $('set-key').value.trim(),
      imageMode: $('set-img-mode').value,
      visualQuiz: $('set-visual-quiz').checked,
      searchCx: $('set-cx').value.trim(),
      voice: $('set-voice').value,
      rate: +$('set-rate').value,
      wbId: $('set-wb').value.trim(),
    });
    store.save(); toast('✅ 저장되었습니다');
  };
  $('btn-test-key').onclick = async () => {
    const btn = $('btn-test-key');
    const msgEl = $('key-test-msg');
    btn.disabled = true;
    btn.textContent = '테스트 중...';
    const res = await testApiKey($('set-key').value);
    btn.disabled = false;
    btn.textContent = '🔍 키 테스트';
    msgEl.style.display = 'block';
    msgEl.style.color = res.ok ? 'var(--ok)' : 'var(--bad)';
    msgEl.textContent = res.message;
  };
  $('btn-clear-img-cache').onclick = async () => {
    await clearImageCache();
    toast('🗑 저장된 단어 이미지 캐시를 비웠습니다');
  };
  $('btn-test-voice').onclick = () => speak('Consistent retrieval practice makes memories last.', { rate: +$('set-rate').value });
  $('btn-naver-pick-wb')?.addEventListener('click', openWordbookPicker);
  if ($('btn-naver-sync-now')) {
    $('btn-naver-sync-now').onclick = () => {
      s.wbId = $('set-wb').value.trim();
      store.save();
      syncWords(false);
    };
  }
  if ($('btn-naver-relogin')) {
    $('btn-naver-relogin').onclick = () => {
      s.wbId = $('set-wb').value.trim();
      store.save();
      window.MemoraNative.logoutNaver();
      window.MemoraNative.openNaverLogin(s.wbId || '');
    };
  }
  if ($('btn-naver-logout')) {
    $('btn-naver-logout').onclick = () => {
      window.MemoraNative.logoutNaver();
      toast('🔓 네이버 로그아웃되었습니다');
      settings();
    };
  }
  $('btn-pin-widget').onclick = () => {
    if (window.MemoraNative?.requestPinWidget) {
      const ok = window.MemoraNative.requestPinWidget();
      if (!ok) toast('홈 화면 빈 공간을 길게 눌러 [위젯 → Memora 단어장]을 추가해 주세요.');
    } else {
      toast('안드로이드 앱(APK)에서 실행 시 홈 화면에 위젯을 바로 추가합니다.');
    }
  };
  $('btn-refresh-widget').onclick = () => {
    store.save();
    window.MemoraNative?.refreshWidget?.();
    toast('🔄 위젯에 최신 단어장을 동기화했습니다');
  };
  $('btn-export').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([store.exportData()], { type: 'application/json' })); a.download = `memora-backup-${today()}.json`; a.click(); };
  $('imp').onchange = async (e) => { store.importData(await e.target.files[0].text()); toast('불러오기 완료'); };
  $('btn-reset').onclick = () => { if (confirm('학습 기록(복습 일정·달력)을 모두 초기화할까요? 단어는 유지됩니다.')) { store.resetProgress(); toast('초기화됨'); } };
}

// ---------- Native Widget Sync & Boot ----------
window.addEventListener('visibilitychange', () => {
  if (!document.hidden && store.pullNativeIfNewer()) router();
});
window.addEventListener('memora-native-updated', () => {
  if (store.pullNativeIfNewer()) router();
});
window.addEventListener('memora-naver-wordbooks', (e) => {
  const d = e.detail || {};
  if (d.ok) {
    renderWordbookPickerModal({
      loading: false,
      wordbooks: d.wordbooks || [],
      selectedIds: d.selectedWbIds || getSelectedWbIds(),
    });
  } else {
    renderWordbookPickerModal({
      loading: false,
      error: d.error || '단어장 목록을 불러오지 못했습니다.',
    });
  }
});
window.addEventListener('memora-naver-sync', (e) => {
  const d = e.detail || {};
  const pulled = store.pullNativeIfNewer();
  if (pulled || d.ok) router();
  if (d.ok) {
    if (!d.silent || d.added > 0) {
      const activeCnt = d.activeTotal || d.total;
      toast(
        d.added > 0
          ? `✅ 네이버 실시간 동기화: 새 단어 +${d.added}개 (선택 단어장 ${activeCnt}개)`
          : `✅ 네이버 단어장 최신 상태 (선택 단어장 ${activeCnt}개)`
      );
    }
  } else if (!d.silent) {
    toast(d.error || '네이버 동기화에 실패했습니다');
  }
});
store.pullNativeIfNewer();
router();
syncWords(true).then((added) => { if (added || Object.keys(S().words).length) router(); });
