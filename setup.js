// 교사 설정 화면: 곡(파일·오프셋·가사·타이밍), 조(조원·파트 배정), JSON 백업
import { h, fmt, toast, uid, round2, download, topbar, today, PALETTE, memberParts, singersLabel } from './util.js';
import { cfg, setCfg, saveCfg, flushCfg, song as getSong, group as getGroup, getFile, putFile, fileKeys, fileKey } from './store.js';
import * as A from './audio.js';

const AUDIO_ACCEPT = 'audio/*,.mp3,.m4a,.wav,.aac,.ogg,.flac';
const FILE_KINDS = [
  ['orig', '원곡 (가수 목소리)', AUDIO_ACCEPT],
  ['mr', 'MR (반주)', AUDIO_ACCEPT],
  ['video', '뮤비 영상 (PC에서만 필요)', 'video/*,.mp4,.webm,.mov'],
];
const SHORT = { orig: '원곡', mr: 'MR', video: '뮤비' };

export function renderSetup(root, [kind, id]) {
  if (kind === 'song') return songEditor(root, id);
  if (kind === 'group') return groupEditor(root, id);
  return setupHome(root);
}

// ---------------------------------------------------------------- 설정 첫 화면
function setupHome(root) {
  root.append(topbar('교사 설정', '#/'));

  const songList = h('div', { class: 'list' });
  root.append(h('section', { class: 'card' },
    h('h2', {}, '🎵 곡'),
    songList,
    h('button', {
      class: 'btn', onclick: () => {
        const s = { id: uid(), title: '새 곡', offset: 0, lines: [], files: {} };
        cfg.songs.push(s); saveCfg();
        location.hash = `#/setup/song/${s.id}`;
      },
    }, '+ 곡 추가')));

  const groupList = h('div', { class: 'list' });
  root.append(h('section', { class: 'card' },
    h('h2', {}, '👥 조'),
    groupList,
    h('button', {
      class: 'btn', onclick: () => {
        const g = { id: uid(), name: `${cfg.groups.length + 1}조`, songId: cfg.songs[0] ? cfg.songs[0].id : '', members: [], assign: [] };
        cfg.groups.push(g); saveCfg();
        location.hash = `#/setup/group/${g.id}`;
      },
    }, '+ 조 추가')));

  // 백업
  const imp = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: importJson });
  const storageInfo = h('p', { class: 'hint' });
  root.append(h('section', { class: 'card' },
    h('h2', {}, '💾 설정 백업 (JSON)'),
    h('p', { class: 'hint' }, '곡 이름·가사·타이밍·오프셋·조·파트 배정만 저장돼요. 음원/영상 파일은 들어가지 않으니, 다른 기기에서는 JSON을 불러온 뒤 곡마다 파일을 다시 불러오세요.'),
    h('div', { class: 'row' },
      h('button', { class: 'btn', onclick: exportJson }, '⬇ 내보내기'),
      h('button', { class: 'btn', onclick: () => imp.click() }, '⬆ 불러오기'),
      imp),
    storageInfo));

  if (navigator.storage && navigator.storage.estimate) {
    navigator.storage.estimate().then(e => {
      storageInfo.textContent = `이 기기 저장 공간 사용: ${(e.usage / 1048576).toFixed(0)}MB / 약 ${(e.quota / 1048576 / 1024).toFixed(1)}GB`;
    }).catch(() => {});
  }

  fileKeys().then(keys => {
    if (!cfg.songs.length) songList.append(h('p', { class: 'hint' }, '아직 곡이 없어요. "+ 곡 추가"를 누르세요.'));
    for (const s of cfg.songs) {
      const timed = s.lines.filter(l => l.start != null && l.end != null).length;
      songList.append(h('a', { class: 'item', href: `#/setup/song/${s.id}` },
        h('div', { class: 'item-main' }, s.title || '(제목 없음)'),
        h('div', { class: 'item-sub' },
          `가사 ${s.lines.length}줄 · 타이밍 ${timed}/${s.lines.length} `,
          FILE_KINDS.map(([k]) => h('span', { class: 'badge ' + (keys.has(fileKey(s.id, k)) ? 'ok' : 'no') }, SHORT[k])))));
    }
    if (!cfg.groups.length) groupList.append(h('p', { class: 'hint' }, '아직 조가 없어요.'));
    for (const g of cfg.groups) {
      const s = getSong(g.songId);
      const assigned = s ? s.lines.filter((_, i) => (g.assign[i] || []).length).length : 0;
      groupList.append(h('a', { class: 'item', href: `#/setup/group/${g.id}` },
        h('div', { class: 'item-main' }, g.name),
        h('div', { class: 'item-sub' }, `${s ? s.title : '곡 미지정'} · 조원 ${g.members.length}명 · 파트 배정 ${assigned}/${s ? s.lines.length : 0}줄`)));
    }
  });
}

async function exportJson() {
  await flushCfg();
  const data = { app: 'idol-rec', version: 1, exportedAt: new Date().toISOString(), songs: cfg.songs, groups: cfg.groups };
  download(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), `아이돌녹음_설정_${today()}.json`);
}

async function importJson(e) {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    if (!Array.isArray(data.songs) || !Array.isArray(data.groups)) throw new Error('형식이 달라요');
    if (!confirm(`설정을 불러올까요?\n곡 ${data.songs.length}개, 조 ${data.groups.length}개\n\n지금 설정은 덮어써져요. (이 기기의 음원 파일과 학생 녹음은 그대로 남아요)`)) return;
    setCfg(data);
    await flushCfg();
    A.clearSegCache();
    toast('설정을 불러왔어요');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } catch (err) {
    alert('JSON 파일을 읽을 수 없어요: ' + err.message);
  }
}

// ---------------------------------------------------------------- 곡 편집
function songEditor(root, id) {
  const s = getSong(id);
  if (!s) { location.hash = '#/setup'; return; }
  root.append(topbar('곡 설정', '#/setup'));

  // 1. 곡 이름
  root.append(h('section', { class: 'card' },
    h('h2', {}, '1. 곡 이름'),
    h('input', { class: 'inp', value: s.title, oninput: e => { s.title = e.target.value; saveCfg(); } })));

  // 2. 파일
  const filesCard = h('section', { class: 'card' });
  root.append(filesCard);

  const offset = offsetSection(s);
  const timing = timingSection(s);

  async function renderFiles() {
    const keys = await fileKeys();
    filesCard.replaceChildren(
      h('h2', {}, '2. 파일 불러오기'),
      h('p', { class: 'hint' }, '파일은 인터넷에 올라가지 않고 이 기기의 브라우저 안에만 저장돼요. 휴대폰에는 원곡·MR, PC에는 원곡·MR·뮤비를 불러오세요.'),
      ...FILE_KINDS.map(([kind, label, accept]) => {
        const has = keys.has(fileKey(s.id, kind));
        const inp = h('input', {
          type: 'file', accept, hidden: true, onchange: async (e) => {
            const f = e.target.files[0];
            e.target.value = '';
            if (!f) return;
            toast('저장 중...');
            try {
              await putFile(s.id, kind, new Blob([f], { type: f.type }));
              s.files[kind] = { name: f.name, size: f.size };
              if (kind === 'orig') s.duration = await A.mediaDuration(f) || s.duration || null;
              saveCfg();
              A.clearSegCache(s.id);
              offset.reset();
              timing.reset();
              toast('저장했어요');
            } catch (err) {
              alert('저장하지 못했어요: ' + (err && err.message || err));
            }
            renderFiles();
          },
        });
        const info = s.files[kind];
        return h('div', { class: 'file-row' },
          h('div', { class: 'grow' },
            h('b', {}, label),
            h('div', { class: 'hint' }, has ? `✓ ${info ? info.name : '저장됨'}${info && info.size ? ` (${(info.size / 1048576).toFixed(1)}MB)` : ''}` : '아직 없음')),
          h('button', { class: 'btn small' + (has ? '' : ' primary'), onclick: () => inp.click() }, has ? '바꾸기' : '불러오기'),
          inp);
      }));
  }
  renderFiles();

  // 3. 오프셋
  root.append(offset.el);

  // 4. 가사
  const ta = h('textarea', { class: 'inp', rows: 10, placeholder: '가사를 한 줄씩 붙여넣으세요.\n빈 줄은 자동으로 빠져요.' });
  ta.value = s.lines.map(l => l.text).join('\n');
  root.append(h('section', { class: 'card' },
    h('h2', {}, '4. 가사'),
    h('p', { class: 'hint' }, '한 줄 = 자막 한 줄 = 파트 배정 단위예요. 수정 후 "가사 적용"을 누르세요.'),
    ta,
    h('button', {
      class: 'btn primary', onclick: () => {
        const texts = ta.value.split(/\r?\n/).map(t => t.trim()).filter(Boolean);
        if (s.lines.length && texts.length !== s.lines.length &&
          !confirm(`줄 수가 바뀌었어요 (${s.lines.length}줄 → ${texts.length}줄).\n타이밍과 파트 배정은 줄 번호 순서대로 남아요. 계속할까요?`)) return;
        s.lines = texts.map((t, i) => ({
          text: t,
          start: s.lines[i] ? s.lines[i].start : null,
          end: s.lines[i] ? s.lines[i].end : null,
        }));
        saveCfg();
        timing.refresh();
        toast(`가사 ${s.lines.length}줄 적용`);
      },
    }, '가사 적용')));

  // 5. 타이밍
  root.append(timing.el);

  // 삭제
  root.append(h('section', { class: 'card' },
    h('button', {
      class: 'btn danger', onclick: () => {
        const used = cfg.groups.filter(g => g.songId === s.id).map(g => g.name);
        if (!confirm(`"${s.title}" 곡을 삭제할까요?` + (used.length ? `\n이 곡을 쓰는 조: ${used.join(', ')}` : ''))) return;
        cfg.songs = cfg.songs.filter(x => x !== s);
        saveCfg();
        location.hash = '#/setup';
      },
    }, '곡 삭제')));

  return () => { offset.stop(); timing.stop(); };
}

// ---- 3. 원곡/MR 오프셋
function offsetSection(s) {
  let bufs = null, nodes = [], T = 0, P = 0, playing = false, raf = 0, gMr = null;

  const offInp = h('input', { type: 'number', step: '0.01', class: 'inp num', onchange: e => setOff(parseFloat(e.target.value) || 0) });
  const posInp = h('input', { type: 'number', step: '1', min: '0', class: 'inp num' });
  const split = h('input', { type: 'checkbox', checked: true, onchange: () => { if (playing) restart(); } });
  const mrVol = h('input', { type: 'range', min: '0', max: '1.5', step: '0.05', value: '1', oninput: () => { if (gMr) gMr.gain.value = +mrVol.value; } });
  const posLbl = h('span', { class: 'mono' }, '');
  const playBtn = h('button', { class: 'btn primary', onclick: () => (playing ? stop() : play()) }, '▶ 같이 듣기');

  function showOff() { offInp.value = (s.offset || 0).toFixed(2); }
  showOff();
  posInp.value = String(Math.max(0, Math.floor(s.lines[0] && s.lines[0].start != null ? s.lines[0].start - 2 : 0)));

  function setOff(v) {
    s.offset = Math.round(v * 1000) / 1000;
    showOff(); saveCfg(); A.clearSegCache(s.id);
    if (playing) restart();
  }
  async function load() {
    if (bufs) return bufs;
    const [o, m] = await Promise.all([getFile(s.id, 'orig'), getFile(s.id, 'mr')]);
    if (!o || !m) throw new Error('원곡과 MR 파일을 모두 먼저 불러와 주세요');
    toast('음원 읽는 중...', 5000);
    bufs = { orig: await A.decodeBlob(o), mr: await A.decodeBlob(m) };
    return bufs;
  }
  function stopNodes() { for (const n of nodes) { try { n.onended = null; n.stop(); } catch (e) { /* 무시 */ } } nodes = []; }
  async function play(from) {
    try { await load(); } catch (e) { toast(e.message); return; }
    stopNodes();
    const c = A.getCtx(); await c.resume();
    P = Math.max(0, from != null ? from : (+posInp.value || 0));
    T = c.currentTime + 0.1;
    const a = c.createBufferSource(); a.buffer = bufs.orig;
    const ga = c.createGain(); ga.gain.value = 0.9;
    const pa = c.createStereoPanner(); pa.pan.value = split.checked ? -1 : 0;
    a.connect(ga).connect(pa).connect(c.destination);
    a.start(T, P);
    const b = c.createBufferSource(); b.buffer = bufs.mr;
    gMr = c.createGain(); gMr.gain.value = +mrVol.value;
    const pb = c.createStereoPanner(); pb.pan.value = split.checked ? 1 : 0;
    b.connect(gMr).connect(pb).connect(c.destination);
    const mrPos = P + (s.offset || 0);
    if (mrPos >= 0) b.start(T, mrPos); else b.start(T - mrPos, 0);
    nodes = [a, b];
    a.onended = () => stop();
    playing = true; playBtn.textContent = '■ 멈춤';
    cancelAnimationFrame(raf);
    const tick = () => { raf = requestAnimationFrame(tick); posLbl.textContent = '재생 위치 ' + fmt(cur()); };
    tick();
  }
  const cur = () => P + (A.getCtx().currentTime - T);
  function restart() { play(cur()); }
  function stop() { stopNodes(); playing = false; playBtn.textContent = '▶ 같이 듣기'; cancelAnimationFrame(raf); }
  async function auto() {
    try { await load(); } catch (e) { toast(e.message); return; }
    toast('자동으로 찾는 중...');
    await new Promise(r => setTimeout(r, 60));
    setOff(A.estimateOffset(bufs.orig, bufs.mr));
    toast(`오프셋 ${s.offset.toFixed(2)}초로 맞췄어요. 같이 들으며 확인하세요.`, 4000);
  }
  const nudge = (d) => h('button', { class: 'btn tiny', onclick: () => setOff((s.offset || 0) + d) }, (d > 0 ? '+' : '−') + Math.abs(d));

  const el = h('section', { class: 'card' },
    h('h2', {}, '3. 원곡 ↔ MR 시작점 맞추기'),
    h('p', { class: 'hint' }, '원곡과 MR을 동시에 틀어 반주가 겹쳐 들리는지 확인해요. 메아리처럼 두 번 들리면 오프셋을 조정하세요. ',
      h('b', {}, 'MR 시간 = 원곡 시간 + 오프셋'), ' (MR 앞에 무음이 더 길면 +)'),
    h('div', { class: 'row wrap' },
      h('label', { class: 'lbl' }, '오프셋(초) ', offInp),
      nudge(-1), nudge(-0.1), nudge(-0.01), nudge(0.01), nudge(0.1), nudge(1),
      h('button', { class: 'btn small', onclick: auto }, '🔍 자동 찾기')),
    h('div', { class: 'row wrap' },
      h('label', { class: 'lbl' }, '여기서부터(초) ', posInp),
      playBtn,
      posLbl),
    h('div', { class: 'row wrap' },
      h('label', { class: 'lbl' }, split, ' 원곡은 왼쪽, MR은 오른쪽으로 나눠 듣기'),
      h('label', { class: 'lbl' }, 'MR 볼륨 ', mrVol)));

  return { el, stop, reset() { stop(); bufs = null; } };
}

// ---- 5. 타이밍 탭
function timingSection(s) {
  let audio = null, url = null, ptr = 0, active = -1, raf = 0, stopAt = null, rows = [];
  const el = h('section', { class: 'card' });
  const nowBox = h('div', { class: 'tap-now' });
  const timeLbl = h('span', { class: 'mono' }, '0:00.0');
  const seek = h('input', { type: 'range', min: '0', max: '1000', value: '0', class: 'seek grow', oninput: () => { if (audio && audio.duration) audio.currentTime = seek.value / 1000 * audio.duration; } });
  const playBtn = h('button', { class: 'btn', onclick: togglePlay }, '▶ 재생');
  const tapNext = h('button', { class: 'btn tap', onpointerdown: (e) => { e.preventDefault(); next(); } }, '다음 줄 시작', h('small', {}, 'Space'));
  const tapEnd = h('button', { class: 'btn tap end', onpointerdown: (e) => { e.preventDefault(); endLine(); } }, '줄 끝 (쉼)', h('small', {}, 'Enter'));
  const list = h('div', { class: 'tlist' });

  async function ensureAudio() {
    if (audio) return true;
    const b = await getFile(s.id, 'orig');
    if (!b) { toast('원곡 파일을 먼저 불러오세요'); return false; }
    url = URL.createObjectURL(b);
    audio = new Audio(url);
    audio.preload = 'auto';
    audio.onplay = () => { playBtn.textContent = '⏸ 일시정지'; loop(); };
    audio.onpause = () => { playBtn.textContent = '▶ 재생'; };
    await new Promise(r => { audio.onloadedmetadata = r; audio.onerror = r; });
    return true;
  }
  async function togglePlay() {
    if (!(await ensureAudio())) return;
    if (audio.paused) { stopAt = null; audio.play(); } else audio.pause();
  }
  function loop() {
    cancelAnimationFrame(raf);
    const tick = () => {
      if (!audio) return;
      const t = audio.currentTime;
      timeLbl.textContent = fmt(t);
      if (audio.duration) seek.value = String(Math.round(t / audio.duration * 1000));
      if (stopAt != null && t >= stopAt) { audio.pause(); stopAt = null; }
      rows.forEach((r, i) => {
        const ln = s.lines[i];
        r.classList.toggle('now', ln.start != null && ln.end != null && t >= ln.start && t < ln.end);
      });
      if (!audio.paused) raf = requestAnimationFrame(tick);
    };
    tick();
  }
  function tapTime() {
    if (!audio || audio.paused) { toast('먼저 ▶ 재생을 누르세요'); return null; }
    return round2(audio.currentTime);
  }
  function next() {
    const t = tapTime(); if (t == null) return;
    if (active >= 0) s.lines[active].end = t;
    if (ptr < s.lines.length) {
      s.lines[ptr].start = t;
      s.lines[ptr].end = null;
      active = ptr; ptr++;
    } else active = -1;
    saveCfg(); renderList(); showNow();
  }
  function endLine() {
    const t = tapTime(); if (t == null) return;
    if (active >= 0) { s.lines[active].end = t; active = -1; saveCfg(); renderList(); showNow(); }
  }
  function showNow() {
    const a = active >= 0 ? s.lines[active] : null;
    const n = ptr < s.lines.length ? s.lines[ptr] : null;
    nowBox.replaceChildren(
      h('div', { class: 'tap-cur' }, a ? `지금 줄 ${active + 1}: ${a.text}` : '(지금 부르는 줄 없음)'),
      h('div', { class: 'tap-next' }, n ? `다음에 탭할 줄 ${ptr + 1}: ${n.text}` : '마지막 줄까지 탭했어요'));
  }
  async function fromLine(i) {
    if (!(await ensureAudio())) return;
    ptr = i; active = -1;
    let st = s.lines[i].start;
    if (st == null && i > 0) st = s.lines[i - 1].end != null ? s.lines[i - 1].end : s.lines[i - 1].start;
    if (st == null) st = audio.currentTime + 3;
    audio.currentTime = Math.max(0, st - 3);
    stopAt = null;
    audio.play();
    renderList(); showNow();
  }
  async function playLine(i) {
    const ln = s.lines[i];
    if (ln.start == null) { toast('시작 시간이 없어요'); return; }
    if (!(await ensureAudio())) return;
    audio.currentTime = Math.max(0, ln.start - 0.3);
    stopAt = (ln.end != null ? ln.end : ln.start + 5) + 0.2;
    audio.play();
  }
  function shiftAll(d) {
    for (const ln of s.lines) {
      if (ln.start != null) ln.start = Math.max(0, round2(ln.start + d));
      if (ln.end != null) ln.end = Math.max(0, round2(ln.end + d));
    }
    saveCfg(); renderList();
  }
  function timeInp(ln, k) {
    return h('input', {
      type: 'number', step: '0.05', min: '0', class: 'inp tnum', value: ln[k] != null ? ln[k].toFixed(2) : '',
      placeholder: k === 'start' ? '시작' : '끝',
      onchange: (e) => { const v = e.target.value.trim(); ln[k] = v === '' ? null : Math.max(0, round2(parseFloat(v))); saveCfg(); },
    });
  }
  function renderList() {
    rows = s.lines.map((ln, i) => h('div', { class: 'trow' + (i === ptr ? ' ptr' : '') + (i === active ? ' act' : '') },
      h('span', { class: 'num' }, i + 1),
      h('span', { class: 'ttext' }, ln.text),
      h('span', { class: 'tctl' },
        timeInp(ln, 'start'), timeInp(ln, 'end'),
        h('button', { class: 'btn tiny', title: '이 줄 듣기', onclick: () => playLine(i) }, '▶'),
        h('button', { class: 'btn tiny', title: '이 줄부터 탭 다시 하기', onclick: () => fromLine(i) }, '여기부터'))));
    list.replaceChildren(...rows);
    if (!s.lines.length) list.append(h('p', { class: 'hint' }, '먼저 4번에서 가사를 적용하세요.'));
  }
  function refresh() {
    ptr = Math.min(ptr, s.lines.length); active = -1;
    renderList(); showNow();
  }
  function onKey(e) {
    if (!document.body.contains(el)) return;
    if (e.target.closest && e.target.closest('input, textarea, select')) return;
    if (e.code === 'Space') { e.preventDefault(); next(); }
    else if (e.code === 'Enter' || e.code === 'NumpadEnter') { e.preventDefault(); endLine(); }
  }
  document.addEventListener('keydown', onKey);

  el.append(
    h('h2', {}, '5. 가사 타이밍'),
    h('p', { class: 'hint' }, '원곡을 재생하면서 각 줄을 부르기 시작할 때 ', h('b', {}, '"다음 줄 시작"'), '(스페이스)을 탭하세요. 앞 줄은 자동으로 끝나요. 간주처럼 쉬는 부분이 오면 ', h('b', {}, '"줄 끝"'), '(엔터)을 탭하세요. 끝난 뒤 숫자를 고치거나 "여기부터"로 일부만 다시 탭할 수 있어요.'),
    h('div', { class: 'row' }, playBtn, timeLbl, seek),
    nowBox,
    h('div', { class: 'row tap-row' }, tapNext, tapEnd),
    h('div', { class: 'row wrap' },
      h('span', { class: 'hint' }, '전체 시간 옮기기:'),
      [-0.1, -0.05, 0.05, 0.1].map(d => h('button', { class: 'btn tiny', onclick: () => shiftAll(d) }, (d > 0 ? '+' : '−') + Math.abs(d) + '초')),
      h('button', {
        class: 'btn tiny danger', onclick: () => {
          if (!confirm('모든 타이밍을 지울까요?')) return;
          s.lines.forEach(l => { l.start = null; l.end = null; });
          ptr = 0; active = -1; saveCfg(); renderList(); showNow();
        },
      }, '타이밍 모두 지우기')),
    h('div', { class: 'thead' }, h('span', {}, '#'), h('span', {}, '가사'), h('span', {}, '시작 / 끝 (초)')),
    list);
  refresh();

  function stop() {
    cancelAnimationFrame(raf);
    if (audio) { audio.pause(); audio = null; }
    if (url) { URL.revokeObjectURL(url); url = null; }
    document.removeEventListener('keydown', onKey);
  }
  function reset() {
    cancelAnimationFrame(raf);
    if (audio) { audio.pause(); audio = null; }
    if (url) { URL.revokeObjectURL(url); url = null; }
  }
  return { el, refresh, stop, reset };
}

// ---------------------------------------------------------------- 조 편집
function groupEditor(root, id) {
  const g = getGroup(id);
  if (!g) { location.hash = '#/setup'; return; }
  root.append(topbar('조 설정', '#/setup'));

  const songSel = h('select', { class: 'inp', onchange: e => { g.songId = e.target.value; saveCfg(); renderAssign(); } },
    h('option', { value: '' }, '— 곡 선택 —'),
    cfg.songs.map(s => h('option', { value: s.id }, s.title)));
  songSel.value = g.songId || '';

  root.append(h('section', { class: 'card' },
    h('h2', {}, '1. 조 이름과 곡'),
    h('input', { class: 'inp', value: g.name, oninput: e => { g.name = e.target.value; saveCfg(); } }),
    songSel));

  // 조원
  const memList = h('div', { class: 'mem-list' });
  const addInp = h('input', { class: 'inp grow', placeholder: '이름 (여러 명은 쉼표로: 상원, 지민, 하준)', onkeydown: e => { if (e.key === 'Enter') addMembers(); } });
  function addMembers() {
    const names = addInp.value.split(/[,，\n]/).map(t => t.trim()).filter(Boolean);
    for (const name of names) {
      g.members.push({ id: uid(), name, color: PALETTE[g.members.length % PALETTE.length] });
    }
    addInp.value = '';
    saveCfg(); renderMembers(); renderAssign();
  }
  function renderMembers() {
    memList.replaceChildren(...g.members.map(m => h('div', { class: 'mem-row' },
      h('input', { type: 'color', value: m.color, title: '자막 색', oninput: e => { m.color = e.target.value; saveCfg(); renderAssign(); } }),
      h('input', { class: 'inp grow', value: m.name, onchange: e => { m.name = e.target.value.trim() || m.name; saveCfg(); renderAssign(); } }),
      h('button', {
        class: 'btn tiny danger', onclick: () => {
          if (!confirm(`${m.name} 조원을 뺄까요? (이 조원의 파트 배정도 지워져요)`)) return;
          g.members = g.members.filter(x => x !== m);
          g.assign = g.assign.map(a => (a || []).filter(x => x !== m.id));
          saveCfg(); renderMembers(); renderAssign();
        },
      }, '✕'))));
    if (!g.members.length) memList.append(h('p', { class: 'hint' }, '조원을 추가하세요.'));
  }
  root.append(h('section', { class: 'card' },
    h('h2', {}, '2. 조원'),
    h('p', { class: 'hint' }, '색깔은 영상 자막에서 이름별 색으로 쓰여요.'),
    memList,
    h('div', { class: 'row' }, addInp, h('button', { class: 'btn primary', onclick: addMembers }, '추가'))));
  renderMembers();

  // 파트 배정
  const assignBox = h('div');
  root.append(h('section', { class: 'card' },
    h('h2', {}, '3. 파트 배정'),
    h('p', { class: 'hint' }, '줄마다 부를 조원을 누르세요. 여러 명을 고르면 함께 부르기(각자 따로 녹음해서 겹쳐요). 쉬는 간격이 3초 이하인 연속된 줄은 한 번에 녹음돼요.'),
    assignBox));

  function renderAssign() {
    const s = getSong(g.songId);
    assignBox.replaceChildren();
    if (!s) { assignBox.append(h('p', { class: 'warn' }, '곡을 먼저 선택하세요.')); return; }
    if (!s.lines.length) { assignBox.append(h('p', { class: 'warn' }, '이 곡에 가사가 없어요. 곡 설정에서 가사를 넣어 주세요.')); return; }
    if (!g.members.length) { assignBox.append(h('p', { class: 'warn' }, '조원을 먼저 추가하세요.')); return; }

    const summary = h('div', { class: 'assign-sum' });
    const unassigned = s.lines.filter((_, i) => !(g.assign[i] || []).length).length;
    summary.append(...g.members.map(m => {
      const n = s.lines.filter((_, i) => (g.assign[i] || []).includes(m.id)).length;
      const p = memberParts(s, g, m.id).length;
      return h('span', { class: 'sum-chip', style: { borderColor: m.color } }, h('b', { style: { color: m.color } }, m.name), ` ${n}줄 · ${p}번 녹음`);
    }));
    if (unassigned) summary.append(h('span', { class: 'sum-chip warnc' }, `배정 안 된 줄 ${unassigned}개`));
    assignBox.append(summary);

    s.lines.forEach((ln, i) => {
      const who = g.assign[i] || [];
      const allOn = g.members.length > 0 && g.members.every(m => who.includes(m.id));
      assignBox.append(h('div', { class: 'as-row' + (who.length ? '' : ' empty') },
        h('div', { class: 'as-line' },
          h('span', { class: 'num' }, i + 1),
          h('span', { class: 'as-text' }, ln.text),
          h('span', { class: 'as-time' }, ln.start != null ? fmt(ln.start) : '타이밍 없음'),
          who.length ? h('span', { class: 'as-who' }, singersLabel(g, who)) : null),
        h('div', { class: 'chips' },
          g.members.map(m => {
            const on = who.includes(m.id);
            return h('button', {
              class: 'chip' + (on ? ' on' : ''), style: on ? { background: m.color, borderColor: m.color } : { borderColor: m.color },
              onclick: () => toggle(i, m.id),
            }, m.name);
          }),
          h('button', { class: 'chip all' + (allOn ? ' on' : ''), onclick: () => setAll(i, !allOn) }, '전체'))));
    });
  }
  function toggle(i, mid) {
    while (g.assign.length < i) g.assign.push([]);
    const a = new Set(g.assign[i] || []);
    if (a.has(mid)) a.delete(mid); else a.add(mid);
    g.assign[i] = g.members.map(m => m.id).filter(x => a.has(x));
    saveCfg(); renderAssign();
  }
  function setAll(i, on) {
    while (g.assign.length < i) g.assign.push([]);
    g.assign[i] = on ? g.members.map(m => m.id) : [];
    saveCfg(); renderAssign();
  }
  renderAssign();

  root.append(h('section', { class: 'card' },
    h('button', {
      class: 'btn danger', onclick: () => {
        if (!confirm(`"${g.name}" 조를 삭제할까요?`)) return;
        cfg.groups = cfg.groups.filter(x => x !== g);
        saveCfg();
        location.hash = '#/setup';
      },
    }, '조 삭제')));
}
