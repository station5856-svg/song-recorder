// 음원 합치기(PC): MR 위에 조원들의 녹음을 제자리에 얹어 한 곡으로 만든다
import { h, fmt, toast, topbar, today, download, memberParts, safeName } from './util.js';
import { cfg, saveCfg, song as getSong, group as getGroup, getFile, putFile, getRecs, recKey, fileKeys, fileKey } from './store.js';
import * as A from './audio.js';

// 소리 크기: 0.05초 조각 중 큰 쪽 30%의 평균 (쉬는 부분은 무시)
function loudness(buf) {
  const d = buf.getChannelData(0), n = Math.round(buf.sampleRate * 0.05), v = [];
  for (let i = 0; i + n <= d.length; i += n) {
    let s = 0;
    for (let k = i; k < i + n; k += 4) s += d[k] * d[k];
    v.push(Math.sqrt(s / (n / 4)));
  }
  v.sort((a, b) => b - a);
  const top = v.slice(0, Math.max(1, Math.ceil(v.length * 0.3)));
  return top.reduce((a, b) => a + b, 0) / top.length || 0;
}
const levelTo = (buf, target) => { const l = loudness(buf); return l < 0.003 ? 1 : Math.min(10, target / l); };

function mixOf(g) {
  const x = g.mix = g.mix || {};
  if (x.mr == null) x.mr = 1;
  if (x.voice == null) x.voice = 1;
  if (x.reverb == null) x.reverb = 0.25;
  x.parts = x.parts || {};
  return x;
}
const partCfg = (x, key) => ({ gain: 1, shift: 0, off: false, ...x.parts[key] });

// 지금 파트 배정에 맞는 녹음(takes)과 아직 없는 파트(missing)
export async function groupTakes(g, s) {
  const recs = new Map((await getRecs()).map(r => [recKey(r.gid, r.mid, r.pkey), r]));
  const takes = [], missing = [];
  for (const m of g.members) {
    memberParts(s, g, m.id).forEach((p, i) => {
      const r = recs.get(recKey(g.id, m.id, p.key));
      if (!r) { missing.push(`${m.name} 파트 ${i + 1}`); return; }
      let singers = 1;
      for (let k = p.first; k <= p.last; k++) singers = Math.max(singers, (g.assign[k] || []).length);
      takes.push({ key: `${m.id}|${p.key}`, m, part: p, no: i + 1, rec: r, singers });
    });
  }
  takes.sort((a, b) => a.rec.start - b.rec.start);
  return { takes, missing };
}

function reverbImpulse(c) {
  const n = Math.round(c.sampleRate * 1.3), b = c.createBuffer(2, n, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3);
  }
  return b;
}

// 미리듣기와 최종 만들기가 같은 연결을 쓴다. from: 곡 시간(초), when: 컨텍스트 시간
function buildGraph(c, song, data, x, from, when) {
  const limiter = c.createDynamicsCompressor();
  limiter.threshold.value = -3; limiter.knee.value = 2; limiter.ratio.value = 16; limiter.attack.value = 0.002; limiter.release.value = 0.1;
  limiter.connect(c.destination);

  const mr = c.createGain(); mr.connect(limiter);
  const voice = c.createGain(); voice.connect(limiter);
  const send = c.createGain(), conv = c.createConvolver();
  conv.buffer = reverbImpulse(c);
  voice.connect(send).connect(conv).connect(limiter);
  const cut = c.createBiquadFilter(); cut.type = 'highpass'; cut.frequency.value = 90; cut.connect(voice);

  const sources = [], gains = new Map();
  const add = (buffer, out, at) => {
    const rel = at - from;
    if (rel <= -buffer.duration) return;
    const b = c.createBufferSource(); b.buffer = buffer; b.connect(out);
    if (rel >= 0) b.start(when + rel); else b.start(when, -rel);
    sources.push(b);
  };
  add(data.mr, mr, -(song.offset || 0));
  for (const t of data.takes) {
    const gn = c.createGain(); gn.connect(cut);
    gains.set(t.key, gn);
    add(t.buf, gn, t.rec.start + partCfg(x, t.key).shift / 1000);
  }
  const apply = () => {
    mr.gain.value = data.mrLevel * x.mr;
    voice.gain.value = x.voice;
    send.gain.value = x.reverb;
    for (const t of data.takes) { const p = partCfg(x, t.key); gains.get(t.key).gain.value = p.off ? 0 : t.level * p.gain; }
  };
  apply();
  return { apply, stop() { for (const b of sources) { try { b.stop(); } catch (e) { /* 무시 */ } } limiter.disconnect(); } };
}

export async function loadMix(g, s) {
  const blob = await getFile(s.id, 'mr');
  if (!blob) throw new Error('이 컴퓨터에 MR 파일이 없어요. 교사 설정에서 불러와 주세요.');
  const { takes, missing } = await groupTakes(g, s);
  const mr = await A.decodeBlob(blob);
  for (const t of takes) {
    t.buf = await A.decodeBlob(t.rec.wav);
    t.level = levelTo(t.buf, 0.17) / Math.sqrt(t.singers);   // 함께 부르는 줄은 조금씩 작게
  }
  return { mr, mrLevel: levelTo(mr, 0.13), takes, missing, duration: s.duration || Math.max(1, mr.duration - (s.offset || 0)) };
}

export async function renderMixdown(g, s, data) {
  const sr = 48000;
  const c = new OfflineAudioContext(2, Math.ceil(data.duration * sr), sr);
  buildGraph(c, s, data, mixOf(g), 0, 0);
  const out = await c.startRendering();
  const chs = [out.getChannelData(0), out.getChannelData(1)];
  const peak = Math.max(A.peakOf(chs[0]), A.peakOf(chs[1]));
  if (peak > 0.98) for (const d of chs) for (let i = 0; i < d.length; i++) d[i] *= 0.98 / peak;
  return A.encodeWav(chs, sr);
}

// 조 고르기 (음원 합치기·영상 만들기 공용)
export async function groupPicker(root, title, base) {
  const list = h('div', { class: 'pick-list' });
  root.append(topbar(title, '#/'), list);
  const keys = await fileKeys();
  if (!cfg.groups.length) list.append(h('div', { class: 'card' }, '등록된 조가 없어요. 교사 설정에서 조를 만들거나, 녹음 ZIP을 불러오세요.'));
  for (const g of cfg.groups) {
    const s = getSong(g.songId);
    const t = s ? await groupTakes(g, s) : { takes: [], missing: [] };
    const mixed = keys.has(fileKey(g.id, 'mix'));
    list.append(h('a', { class: 'pick', href: `#/${base}/${g.id}` },
      h('div', { class: 'pick-main' }, g.name),
      h('div', { class: 'pick-sub' }, `${s ? `🎵 ${s.title}` : '곡 미지정'} · 녹음 ${t.takes.length}/${t.takes.length + t.missing.length}`),
      h('div', { class: 'pick-badge' + (mixed ? ' ok' : '') }, mixed ? '✓ 합친 음원' : '합치기 전')));
  }
}

export async function renderMix(root, [gid]) {
  if (!gid) return groupPicker(root, '음원 합치기', 'mix');
  const g = getGroup(gid), s = g && getSong(g.songId);
  if (!g || !s) { location.hash = '#/mix'; return; }
  const loading = h('div', { class: 'card' }, '음원 읽는 중...', h('div', { class: 'spinner' }));
  root.append(topbar(`음원 합치기 · ${g.name}`, '#/mix'), loading);
  let data, old;
  try { data = await loadMix(g, s); old = await getFile(g.id, 'mix'); }
  catch (e) { loading.replaceChildren('⚠ ' + (e && e.message || e)); return; }
  if (!loading.isConnected) return;   // 읽는 동안 다른 화면으로 나감
  loading.remove();

  const x = mixOf(g);
  let graph = null, T0 = 0, P = 0, raf = 0, alive = true;
  const c = A.getCtx();
  const cur = () => (graph ? P + c.currentTime - T0 : P);

  const playBtn = h('button', { class: 'btn primary', onclick: () => (graph ? pause() : play(P)) }, '▶ 재생');
  const time = h('span', { class: 'mono' });
  const seek = h('input', { type: 'range', class: 'seek grow', min: '0', max: String(data.duration), step: '0.1', value: '0', oninput: () => { const t = +seek.value; if (graph) play(t); else { P = t; show(); } } });
  function show() { const t = Math.max(0, cur()); time.textContent = `${fmt(t, 0)} / ${fmt(data.duration, 0)}`; seek.value = String(t); }
  function halt() { cancelAnimationFrame(raf); if (graph) graph.stop(); graph = null; playBtn.textContent = '▶ 재생'; }
  function pause() { P = Math.max(0, cur()); halt(); show(); }
  async function play(t) {
    halt();
    await c.resume();
    if (!alive) return;
    halt();
    P = Math.max(0, t >= data.duration - 0.2 ? 0 : t);
    T0 = c.currentTime + 0.1;
    graph = buildGraph(c, s, data, x, P, T0);
    playBtn.textContent = '⏸ 일시정지';
    const tick = () => {
      if (cur() >= data.duration) { halt(); P = 0; show(); return; }
      show(); raf = requestAnimationFrame(tick);
    };
    tick();
  }
  const changed = () => { saveCfg(); if (graph) graph.apply(); };
  const slider = (label, k, max) => h('label', { class: 'lbl' }, label, h('input', { type: 'range', min: '0', max, step: '0.05', value: String(x[k]), oninput: e => { x[k] = +e.target.value; changed(); } }));

  if (data.missing.length) root.append(h('div', { class: 'card warn' }, `⚠ 아직 녹음이 없는 파트: ${data.missing.join(', ')}. 이 부분은 반주만 나와요.`));

  root.append(h('section', { class: 'card' },
    h('h2', {}, '1. 들어 보며 맞추기'),
    h('p', { class: 'hint' }, '목소리 크기는 자동으로 비슷하게 맞춰 두었어요. 아래에서 더 조절할 수 있고, 조절한 값은 저장돼요.'),
    h('div', { class: 'row' }, playBtn, time, seek),
    h('div', { class: 'row wrap' }, slider('반주 ', 'mr', '2'), slider('목소리 전체 ', 'voice', '2'), slider('울림 ', 'reverb', '1'))));

  root.append(h('section', { class: 'card' },
    h('h2', {}, '2. 파트별 조절'),
    h('p', { class: 'hint' }, '목소리가 반주보다 늦으면 −, 빠르면 +를 누르세요. (1000 = 1초)'),
    data.takes.length ? null : h('p', { class: 'warn' }, '이 조의 녹음이 없어요. 다른 컴퓨터에서 녹음했다면 "녹음 내보내기/불러오기"에서 ZIP을 먼저 불러오세요.'),
    data.takes.map(t => {
      const p = partCfg(x, t.key);
      const set = () => { x.parts[t.key] = p; };
      const val = h('b', { class: 'mono' });
      const showShift = () => { val.textContent = `${p.shift > 0 ? '+' : ''}${p.shift}`; };
      showShift();
      const nudge = d => h('button', { class: 'btn tiny', onclick: () => { p.shift = Math.max(-2000, Math.min(2000, p.shift + d)); set(); showShift(); saveCfg(); if (graph) play(cur()); } }, (d > 0 ? '+' : '−') + Math.abs(d));
      return h('div', { class: 'mix-row' },
        h('div', { class: 'row' },
          h('button', { class: 'btn tiny', title: '여기부터 듣기', onclick: () => play(Math.max(0, t.rec.start - 2)) }, '▶'),
          h('span', { class: 'dot', style: { background: t.m.color } }), h('b', { class: 'mix-name' }, `${t.m.name} 파트 ${t.no}`),
          h('span', { class: 'hint mix-text' }, `${fmt(t.part.start, 0)} ${t.part.lines.map(l => l.text).join(' / ')}`)),
        h('div', { class: 'row wrap' },
          h('label', { class: 'lbl' }, h('input', { type: 'checkbox', checked: !p.off, onchange: e => { p.off = !e.target.checked; set(); changed(); } }), '사용'),
          h('label', { class: 'lbl' }, '크기 ', h('input', { type: 'range', min: '0', max: '2.5', step: '0.05', value: String(p.gain), oninput: e => { p.gain = +e.target.value; set(); changed(); } })),
          h('span', { class: 'lbl' }, '밀기 '), nudge(-50), nudge(-10), val, nudge(10), nudge(50)));
    })));

  const result = h('div', { class: 'row wrap' });
  const name = `${safeName(g.name)}_${safeName(s.title)}_합친음원_${today()}.wav`;
  const showResult = blob => result.replaceChildren(
    h('button', { class: 'btn', onclick: () => download(blob, name) }, `⬇ 음원 파일 받기 (${(blob.size / 1048576).toFixed(0)}MB)`),
    h('a', { class: 'btn', href: `#/video/${g.id}` }, '🎬 영상 만들기로'));
  const makeBtn = h('button', {
    class: 'btn primary', disabled: !data.takes.length, onclick: async () => {
      if (graph) pause();
      makeBtn.disabled = true; makeBtn.textContent = '합치는 중...';
      try {
        const wav = await renderMixdown(g, s, data);
        await putFile(g.id, 'mix', wav);
        x.madeAt = Date.now(); saveCfg();
        showResult(wav); toast('한 곡으로 합쳤어요!');
      } catch (e) { console.error(e); alert('합치지 못했어요: ' + (e && e.message || e)); }
      makeBtn.disabled = false; makeBtn.textContent = '🎚 한 곡으로 합치기';
    },
  }, '🎚 한 곡으로 합치기');
  root.append(h('section', { class: 'card' },
    h('h2', {}, '3. 한 곡으로 합치기'),
    h('p', { class: 'hint' }, '합친 음원은 이 브라우저에 저장되고 영상 만들기에서 쓰여요. 조절을 바꿨으면 다시 눌러 주세요.'),
    h('div', { class: 'row' }, makeBtn), result));
  if (old) showResult(old);
  show();
  return () => { alive = false; halt(); };
}
