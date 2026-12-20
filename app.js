// 라우터와 첫 화면
import { h } from './util.js';
import { cfg, loadCfg } from './store.js';
import * as A from './audio.js';
import { renderSetup } from './setup.js';
import { renderSelect } from './select.js';
import { renderRecord } from './record.js';
import { renderTransfer } from './transfer.js';
import { renderMix } from './mix.js';
import { renderVideo } from './video.js';

function renderHome(root) {
  root.append(
    h('div', { class: 'hero' },
      h('div', { class: 'hero-emoji' }, '🎤'),
      h('h1', {}, '우리 반 아이돌 녹음실'),
      h('p', {}, '조별로 노래를 나눠 부르고, 합쳐서 뮤직비디오를 만들어요!')),
    h('div', { class: 'home-btns' },
      h('a', { class: 'home-btn main', href: '#/select' }, h('span', {}, '🎧'), h('b', {}, '학생 녹음하기'), h('small', {}, '조 → 이름 → 파트 고르기')),
      h('a', { class: 'home-btn', href: '#/setup' }, h('span', {}, '🛠'), h('b', {}, '교사 설정'), h('small', {}, '곡·가사·타이밍·조·파트')),
      h('a', { class: 'home-btn', href: '#/transfer' }, h('span', {}, '📦'), h('b', {}, '녹음 내보내기/불러오기'), h('small', {}, '파일로 저장 · 다른 컴퓨터로 옮기기')),
      h('a', { class: 'home-btn', href: '#/mix' }, h('span', {}, '🎚'), h('b', {}, '음원 합치기 (PC)'), h('small', {}, '반주와 목소리를 한 곡으로')),
      h('a', { class: 'home-btn', href: '#/video' }, h('span', {}, '🎬'), h('b', {}, '영상 만들기 (PC)'), h('small', {}, '뮤비에 노래와 자막 넣기'))),
    h('p', { class: 'foot' }, `곡 ${cfg.songs.length}개 · 조 ${cfg.groups.length}개 · 모든 파일은 이 기기 안에만 저장돼요`));
}

const routes = { '': renderHome, setup: renderSetup, select: renderSelect, rec: renderRecord, transfer: renderTransfer, mix: renderMix, video: renderVideo };
let cleanup = null;
let navId = 0;

async function route() {
  const id = ++navId;
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const name = routes[parts[0]] ? parts[0] : '';
  if (cleanup) { try { cleanup(); } catch (e) { console.error(e); } cleanup = null; }
  if (name !== 'rec') A.releaseMic();
  const root = document.getElementById('app');
  root.replaceChildren();
  root.className = 'screen-' + (name || 'home');
  window.scrollTo(0, 0);
  try {
    const c = await routes[name](root, parts.slice(1));
    if (id !== navId) { if (typeof c === 'function') c(); return; }
    cleanup = typeof c === 'function' ? c : null;
  } catch (e) {
    console.error(e);
    root.append(h('div', { class: 'card warn' }, '오류가 났어요: ' + (e && e.message || e)));
  }
}

(async () => {
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* 무시 */ }
  await loadCfg();
  window.addEventListener('hashchange', route);
  route();
})();
