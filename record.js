// 개인 녹음 화면 (휴대폰 세로)
import { h, fmt, toast, memberParts, singersLabel } from './util.js';
import { group as getGroup, song as getSong, getRec, putRec, recKey } from './store.js';
import * as A from './audio.js';

const PRE = 4;            // 파트 시작 몇 초 전부터 원곡 재생
const POST = 1.8;         // 파트 끝난 뒤 몇 초 더 재생
const KEEP_BEFORE = 1.0;  // 저장할 녹음: 파트 시작 1초 전부터 (앞사람 끝 음과 자연스럽게 겹치도록)
const KEEP_AFTER = 1.5;   // 파트 끝 1.5초 후까지 (끝 음을 끄는 여유)
const FADE_IN = 0.15;     // 여유 구간의 시작과 끝은 서서히 커지고 작아진다
const FADE_OUT = 0.5;

const LAT_KEY = 'idol.latencyMs';
export function getLatency() { try { return Number(localStorage.getItem(LAT_KEY)) || 0; } catch (e) { return 0; } }
function setLatency(v) { try { localStorage.setItem(LAT_KEY, String(v)); } catch (e) { /* 무시 */ } }

// 마이크 오류를 쉬운 말로 (마이크 오류가 아니면 null)
export function micMessage(e) {
  switch (e && e.name) {
    case 'NotFoundError':
    case 'OverconstrainedError':
      return '🎤 마이크를 찾을 수 없어요.\n\n마이크나 마이크 달린 이어폰(헤드셋)을 연결한 뒤 새로고침(Ctrl+F5)하고 다시 "준비하기"를 눌러 주세요.\n\n· 데스크톱은 본체에 마이크가 없는 경우가 많아요. USB 헤드셋이 가장 쉬워요.\n· 휴대폰 이어폰을 초록색 구멍에만 꽂으면 마이크는 연결되지 않아요.\n· 윈도우 설정 → 시스템 → 소리 → 입력에 마이크가 보이는지 확인해 주세요.';
    case 'NotAllowedError':
    case 'SecurityError':
      return '🎤 마이크 사용이 막혀 있어요.\n\n주소창 왼쪽 아이콘을 눌러 마이크를 "허용"으로 바꾼 뒤 새로고침해 주세요.\n\n그래도 안 되면 윈도우 설정 → 개인 정보 및 보안 → 마이크에서 "앱이 마이크에 액세스하도록 허용"이 켜져 있는지 확인해 주세요.';
    case 'NotReadableError':
    case 'AbortError':
      return '🎤 마이크를 켤 수 없어요.\n\n다른 프로그램(줌, 팀즈, 녹음기 등)이나 다른 탭이 마이크를 쓰고 있을 수 있어요. 그 프로그램을 끄고 새로고침해 주세요.\n\n마이크를 뺐다가 다시 꽂아 보는 것도 방법이에요.';
    default:
      return null;
  }
}

export function renderRecord(root, [gid, mid, pkey]) {
  const g = getGroup(gid);
  const s = g && getSong(g.songId);
  const m = g && g.members.find(x => x.id === mid);
  if (!g || !s || !m) {
    root.append(h('div', { class: 'card' }, '정보를 찾을 수 없어요. ', h('a', { href: '#/select' }, '선택 화면으로')));
    return;
  }
  const parts = memberParts(s, g, mid).filter(p => p.start != null && p.end != null);
  const idx = parts.findIndex(p => p.key === pkey);
  if (idx < 0) {
    root.append(h('div', { class: 'card' }, '이 파트를 찾을 수 없어요. (파트 배정이 바뀌었을 수 있어요) ', h('a', { href: `#/select/${gid}/${mid}` }, '파트 목록으로')));
    return;
  }
  const part = parts[idx];
  const segStart = Math.max(0, part.start - PRE);
  const segEnd = part.end + POST;
  const lastLine = s.lines[s.lines.length - 1];
  const songDur = s.duration || ((lastLine && lastLine.end) || part.end) + 5;
  const key = recKey(gid, mid, part.key);

  let state = 'init';
  let T0 = 0, playing = false, sources = [], raf = 0, alive = true;
  let origSeg = null, mrSeg = null;
  let capturing = false, chunks = [], capSr = 48000, clip = null, saved = null;
  let wake = null, afterPreview = 'review';

  // ---------- 화면
  const pct = (t) => `${Math.max(0, Math.min(100, t / songDur * 100))}%`;
  const prog = h('div', { class: 'prog' },
    parts.map((p, i) => h('div', { class: 'prog-mark' + (i === idx ? ' cur' : ''), style: { left: pct(p.start), width: pct(p.end - p.start), background: i === idx ? m.color : null } })));
  const head = h('div', { class: 'prog-head', style: { left: pct(part.start) } });
  prog.append(head);

  const lyr = h('div', { class: 'lyrics' });
  const items = [];
  const lo = Math.max(0, part.first - 2), hi = Math.min(s.lines.length - 1, part.last + 1);
  for (let i = lo; i <= hi; i++) {
    const ln = s.lines[i];
    const mine = i >= part.first && i <= part.last;
    const who = g.assign[i] || [];
    const el = h('div', { class: 'lyr ' + (mine ? 'mine' : 'other') + (i > part.last ? ' after' : '') },
      h('div', { class: 'who' }, mine ? (who.length > 1 ? `🎤 나 + ${singersLabel(g, who.filter(x => x !== mid))}` : '🎤 내 차례') : (singersLabel(g, who) || '—')),
      h('div', { class: 'txt' }, ln.text));
    items.push({ el, ln });
    lyr.append(el);
  }

  const cd = h('div', { class: 'countdown', hidden: true });
  const badge = h('div', { class: 'rec-badge', hidden: true }, '● 녹음 중');
  const msg = h('div', { class: 'rec-msg' });
  const ctrls = h('div', { class: 'rec-ctrls' });
  const meterBar = h('div', { class: 'meter-bar' });
  const meter = h('div', { class: 'meter', title: '마이크 소리 크기' }, meterBar);

  const latVal = h('b', { class: 'lat-val' }, `${getLatency()} ms`);
  const latBtn = (d) => h('button', { class: 'btn small', onclick: () => changeLat(d) }, (d > 0 ? '+' : '−') + Math.abs(d));
  const latBox = h('details', { class: 'card lat' },
    h('summary', {}, '⚙ 녹음 지연 보정 (이 기기)'),
    h('p', { class: 'hint' }, '"MR + 내 목소리"로 들었을 때 목소리가 반주보다 ', h('b', {}, '늦게'), ' 들리면 +, ', h('b', {}, '빠르게'), ' 들리면 −를 누르세요. 녹음 직후라면 바로 다시 들어 볼 수 있어요. 이 휴대폰에 저장돼요.'),
    h('div', { class: 'lat-row' }, latBtn(-50), latBtn(-10), latVal, latBtn(10), latBtn(50)));

  root.append(
    h('header', { class: 'rec-top' },
      h('a', { class: 'back', href: `#/select/${gid}/${mid}`, 'aria-label': '뒤로' }, '‹'),
      h('div', { class: 'rec-who' }, h('span', { class: 'dot', style: { background: m.color } }), h('b', {}, m.name), h('span', { class: 'muted' }, ` · ${s.title}`)),
      h('div', { class: 'rec-part' }, `파트 ${idx + 1}/${parts.length}`)),
    h('div', { class: 'prog-wrap' }, prog,
      h('div', { class: 'prog-lbl' }, h('span', {}, '0:00'), h('span', {}, `내 파트 ${fmt(part.start, 0)}~${fmt(part.end, 0)}`), h('span', {}, fmt(songDur, 0)))),
    h('div', { class: 'stage' }, lyr, cd, badge),
    msg,
    meter,
    ctrls,
    h('div', { class: 'earphone' }, '🎧 꼭 이어폰을 끼고 녹음하세요'),
    latBox);

  // ---------- 그리기
  let curIdx = -2;
  function draw(t) {
    // 가장 최근에 시작한 줄이 가운데 오도록 스크롤만 한다 (글자 하이라이트 없음)
    let cur = -1;
    if (t != null) items.forEach(({ ln }, i) => { if (ln.start != null && t > ln.start) cur = i; });
    if (cur !== curIdx) {
      curIdx = cur;
      const target = cur >= 0 ? items[cur].el : items[part.first - lo].el;
      scrollLyrics(target);
    }
    if (t != null) head.style.left = pct(t);
    const left = part.start - (t == null ? Infinity : t);
    if (playing && (state === 'rec' || state === 'practice') && left > 0 && left <= 3) {
      cd.hidden = false; cd.textContent = String(Math.ceil(left));
    } else cd.hidden = true;
  }
  function scrollLyrics(el) {
    const top = el.offsetTop - lyr.clientHeight / 2 + el.clientHeight / 2;
    lyr.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }
  function tick() {
    if (!alive) return;
    raf = requestAnimationFrame(tick);
    const c = A.peekCtx();
    if (playing && c) draw(segStart + (c.currentTime - T0) - (c.outputLatency || 0));
  }

  // ---------- 컨트롤
  const big = (label, cls, fn) => h('button', { class: 'btn big ' + (cls || ''), onclick: fn }, label);
  function renderCtrls() {
    ctrls.replaceChildren();
    badge.hidden = state !== 'rec';
    if (state !== 'rec' && state !== 'practice') cd.hidden = true;
    switch (state) {
      case 'init':
        msg.textContent = '이어폰을 끼고 아래 버튼을 누르세요. 마이크 사용을 "허용"해 주세요.';
        ctrls.append(big('🎧 준비하기', 'primary', prepare));
        break;
      case 'loading':
        msg.textContent = '노래 준비 중... 잠시만 기다려요';
        ctrls.append(h('div', { class: 'spinner' }));
        break;
      case 'ready':
        msg.textContent = saved ? '✓ 이미 녹음한 파트예요. 다시 녹음하면 바뀌어요.' : '녹음 버튼을 누르면 원곡이 나오고, 카운트다운 후 내 차례예요!';
        ctrls.append(
          big('● 녹음 시작', 'rec', () => startPlay('rec')),
          h('div', { class: 'row2' },
            big('🎵 연습 듣기', 'sub', () => startPlay('practice')),
            saved ? big('▶ 저장된 녹음', 'sub', playSaved) : null));
        break;
      case 'rec':
        msg.textContent = '원곡을 들으며 내 가사를 불러요! 끝 음은 끊지 말고 자연스럽게 마무리해요.';
        ctrls.append(big('■ 그만하기', '', cancelRec));
        break;
      case 'practice':
        msg.textContent = '연습 중이에요 (녹음 안 됨)';
        ctrls.append(big('■ 멈춤', '', () => { stopAll(); state = 'ready'; renderCtrls(); }));
        break;
      case 'review':
        msg.textContent = clip && clip.peak < 0.02
          ? '⚠ 목소리가 거의 녹음되지 않았어요. 마이크(이어폰 마이크)를 확인하고 다시 녹음해 보세요.'
          : '녹음 끝! "MR + 내 목소리"로 들어 보고 저장하세요.';
        ctrls.append(
          big('▶ MR + 내 목소리 듣기', 'primary', playPreview),
          h('div', { class: 'row2' },
            big('💾 저장', 'save', save),
            big('↺ 다시 녹음', 'sub', () => startPlay('rec'))));
        break;
      case 'preview':
        msg.textContent = 'MR + 내 목소리 재생 중';
        ctrls.append(big('■ 멈춤', '', () => { stopAll(); state = afterPreview; renderCtrls(); }));
        break;
      case 'saved': {
        msg.textContent = '저장 완료 ✓ 잘했어요!';
        const nxt = parts[idx + 1];
        ctrls.append(
          nxt ? big(`다음 파트 (${idx + 2}/${parts.length}) →`, 'primary', () => { location.hash = `#/rec/${gid}/${mid}/${nxt.key}`; })
            : big('✓ 내 파트 목록으로', 'primary', () => { location.hash = `#/select/${gid}/${mid}`; }),
          h('div', { class: 'row2' },
            big('▶ 다시 듣기', 'sub', playSaved),
            big('↺ 다시 녹음', 'sub', () => startPlay('rec'))));
        break;
      }
    }
  }

  // ---------- 동작
  async function prepare() {
    state = 'loading'; renderCtrls();
    try {
      await A.ensureMic();
      const c = A.getCtx();
      await c.resume();
      await A.startCapture();
      const ranges = parts.map(p => ({ a: Math.max(0, p.start - PRE), b: p.end + POST }));
      origSeg = (await A.getSegments(s, 'orig', ranges))[idx];
      mrSeg = (await A.getSegments(s, 'mr', ranges))[idx];
      if (!alive) return;
      state = 'ready';
    } catch (e) {
      console.error(e);
      state = 'init';
      alert(micMessage(e) || ('준비하지 못했어요: ' + (e && e.message || e)));
    }
    if (alive) renderCtrls();
  }

  function stopAll() {
    for (const n of sources) { try { n.onended = null; n.stop(); } catch (e) { /* 무시 */ } }
    sources = [];
    playing = false;
    releaseWake();
  }

  async function startPlay(mode) {
    stopAll();
    const c = A.getCtx();
    await c.resume();
    if (mode === 'rec' && !A.isReady()) {
      try { await A.ensureMic(); await A.startCapture(); } catch (e) { alert(micMessage(e) || ('마이크를 쓸 수 없어요: ' + (e && e.message || e))); return; }
    }
    const src = c.createBufferSource();
    src.buffer = origSeg;
    const gn = c.createGain(); gn.gain.value = 1;
    src.connect(gn).connect(c.destination);
    T0 = c.currentTime + 0.3;
    // 마지막 0.3초는 부드럽게 줄이기
    const dur = origSeg.duration;
    gn.gain.setValueAtTime(1, T0 + Math.max(0, dur - 0.3));
    gn.gain.linearRampToValueAtTime(0, T0 + dur);
    src.start(T0);
    sources = [src];
    playing = true;
    curIdx = -2;
    if (mode === 'rec') { chunks = []; capSr = c.sampleRate; capturing = true; clip = null; requestWake(); }
    state = mode;
    renderCtrls();
    src.onended = () => {
      if (sources[0] !== src) return;
      playing = false; sources = [];
      if (state === 'rec') setTimeout(finishRec, 250 + Math.max(0, getLatency()));
      else { state = 'ready'; renderCtrls(); }
    };
  }

  function cancelRec() {
    stopAll(); capturing = false; chunks = [];
    state = saved ? 'ready' : 'ready';
    renderCtrls();
  }

  function finishRec() {
    if (!alive || state !== 'rec') return;
    capturing = false;
    releaseWake();
    clip = buildClip();
    state = 'review';
    latBox.open = true;
    renderCtrls();
  }

  // 녹음 조각들을 곡 시간에 맞춰 붙이기
  function buildClip() {
    const sr = capSr;
    const L = getLatency() / 1000;
    const w0 = Math.max(0, part.start - KEEP_BEFORE), w1 = part.end + KEEP_AFTER;
    const n = Math.round((w1 - w0) * sr);
    const out = new Float32Array(n);
    for (const { f, d } of chunks) {
      const t = segStart + (f / sr - T0) - L;     // 이 조각 첫 샘플의 곡 시간
      const i0 = Math.round((t - w0) * sr);
      const a = Math.max(0, -i0), b = Math.min(d.length, n - i0);
      if (b > a) out.set(d.subarray(a, b), i0 + a);
    }
    const fi = Math.min(n >> 1, Math.round(FADE_IN * sr)), fo = Math.min(n >> 1, Math.round(FADE_OUT * sr));
    for (let i = 0; i < fi; i++) out[i] *= i / fi;
    for (let i = 0; i < fo; i++) out[n - 1 - i] *= i / fo;
    return { data: out, start: w0, sr, peak: A.peakOf(out) };
  }

  function changeLat(d) {
    const v = Math.max(-300, Math.min(1500, getLatency() + d));
    setLatency(v);
    latVal.textContent = `${v} ms`;
    if (chunks.length && (state === 'review' || (state === 'preview' && afterPreview === 'review'))) {
      clip = buildClip();
      if (state === 'preview') playPreview();
    }
  }

  async function playMix(vbuf, vstart, peak, back) {
    stopAll();
    const c = A.getCtx();
    await c.resume();
    const mr = c.createBufferSource(); mr.buffer = mrSeg;
    const mg = c.createGain(); mg.gain.value = 0.75;
    mr.connect(mg).connect(c.destination);
    const v = c.createBufferSource(); v.buffer = vbuf;
    const vg = c.createGain(); vg.gain.value = Math.min(6, 0.9 / Math.max(peak, 0.02));
    v.connect(vg).connect(c.destination);
    T0 = c.currentTime + 0.15;
    mr.start(T0);
    const rel = vstart - segStart;
    if (rel >= 0) v.start(T0 + rel); else v.start(T0, -rel);
    sources = [mr, v];
    playing = true; curIdx = -2;
    afterPreview = back;
    state = 'preview';
    renderCtrls();
    mr.onended = () => {
      if (sources[0] !== mr) return;
      playing = false; sources = [];
      state = afterPreview; renderCtrls();
    };
  }
  function playPreview() {
    if (!clip) return;
    playMix(A.floatToBuffer(clip.data, clip.sr), clip.start, clip.peak, 'review');
  }
  async function playSaved() {
    if (!saved) return;
    try {
      const buf = await A.decodeBlob(saved.wav);
      playMix(buf, saved.start, A.peakOf(buf.getChannelData(0)), state === 'saved' ? 'saved' : 'ready');
    } catch (e) { toast('녹음을 재생할 수 없어요'); }
  }

  async function save() {
    if (!clip) return;
    stopAll();
    const rec = {
      gid, mid, pkey: part.key, songId: s.id,
      memberName: m.name, groupName: g.name,
      first: part.first, last: part.last,
      start: clip.start, duration: clip.data.length / clip.sr, sr: clip.sr,
      latencyMs: getLatency(), savedAt: Date.now(),
      wav: A.encodeWav(clip.data, clip.sr),
    };
    try {
      await putRec(key, rec);
      saved = rec;
      chunks = [];
      state = 'saved';
      renderCtrls();
      toast('저장했어요!');
    } catch (e) {
      alert('저장하지 못했어요: ' + (e && e.message || e));
    }
  }

  // 화면 꺼짐 방지
  async function requestWake() {
    try { if (navigator.wakeLock) wake = await navigator.wakeLock.request('screen'); } catch (e) { /* 무시 */ }
  }
  function releaseWake() { if (wake) { try { wake.release(); } catch (e) { /* 무시 */ } wake = null; } }

  // 마이크 입력
  const offCap = A.onCapture(({ f, d }) => {
    if (capturing) chunks.push({ f, d });
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += d[i] * d[i];
    const rms = Math.sqrt(sum / (d.length / 4));
    meterBar.style.width = Math.min(100, rms * 400) + '%';
  });

  // ---------- 시작
  draw(null);
  tick();
  getRec(key).then(r => {
    saved = r || null;
    if (A.isReady()) prepare(); else renderCtrls();
  });
  requestAnimationFrame(() => scrollLyrics(items[part.first - lo].el));

  return () => {
    alive = false;
    cancelAnimationFrame(raf);
    stopAll();
    offCap();
  };
}
