// 영상 만들기(PC): 뮤비 화면 + 합친 음원 + 이름별 색 자막을 실시간으로 녹화한다
import { h, fmt, toast, topbar, today, download, safeName } from './util.js';
import { saveCfg, song as getSong, group as getGroup, getFile } from './store.js';
import * as A from './audio.js';
import { groupPicker, groupTakes } from './mix.js';

const W = 1280, H = 720;
const FONT = '"Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
const TYPES = ['video/mp4;codecs=avc1.64001F,mp4a.40.2', 'video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];

// 지금 보여 줄 자막 줄. 다음 줄까지 2초 이하로 쉬면 계속 보여 준다.
export function lineAt(lines, t) {
  let i = -1;
  lines.forEach((l, k) => { if (l.start != null && t >= l.start - 0.2) i = k; });
  if (i < 0) return -1;
  const end = lines[i].end != null ? lines[i].end : lines[i].start + 4;
  const next = lines[i + 1];
  return t < end + 0.3 || (next && next.start != null && next.start - end <= 2) ? i : -1;
}

// 1초에 30번 부르는 시계. 화면 갱신(requestAnimationFrame)은 창이 가려지면 느려져서 Worker 타이머를 쓴다
function makeClock(fn) {
  const url = URL.createObjectURL(new Blob(["let t; onmessage = e => { clearInterval(t); if (e.data) t = setInterval(() => postMessage(0), 1000 / 30); };"], { type: "application/javascript" }));
  const w = new Worker(url);
  w.onmessage = fn;
  return { start() { w.postMessage(1); }, stop() { w.postMessage(0); }, close() { w.terminate(); URL.revokeObjectURL(url); } };
}

function drawFrame(x, video, g, s, t, opt) {
  x.globalAlpha = 1;
  const bg = x.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#2a1d4d'); bg.addColorStop(1, '#160d2b');
  x.fillStyle = bg; x.fillRect(0, 0, W, H);
  if (video && video.readyState >= 2 && t + (s.videoOffset || 0) >= 0) {
    const k = Math.min(W / video.videoWidth, H / video.videoHeight);
    const w = video.videoWidth * k, v = video.videoHeight * k;
    x.fillStyle = '#000'; x.fillRect(0, 0, W, H);
    x.drawImage(video, (W - w) / 2, (H - v) / 2, w, v);
  }
  x.textBaseline = 'alphabetic'; x.lineJoin = 'round'; x.textAlign = 'center';
  const text = (str, cx, y, size, color, weight = 800) => {
    x.font = `${weight} ${size}px ${FONT}`;
    const w = x.measureText(str).width;
    if (w > W - 100) x.font = `${weight} ${Math.floor(size * (W - 100) / w)}px ${FONT}`;
    x.lineWidth = Math.max(4, size / 6); x.strokeStyle = 'rgba(0,0,0,.85)';
    x.strokeText(str, cx, y); x.fillStyle = color; x.fillText(str, cx, y);
  };

  const i = lineAt(s.lines, t);
  if (opt.title && t < 4.5 && i < 0) {
    x.globalAlpha = Math.max(0, Math.min(1, t / 0.5, (4.5 - t) / 0.5));
    x.fillStyle = 'rgba(0,0,0,.45)'; x.fillRect(0, 240, W, 250);
    text(s.title, W / 2, 335, 70, '#fff');
    text(g.name, W / 2, 400, 42, '#ffc53d');
    text(g.members.map(m => m.name).join('  '), W / 2, 455, 32, '#fff', 600);
    x.globalAlpha = 1;
  }
  if (i < 0) return;
  const who = g.members.filter(m => (g.assign[i] || []).includes(m.id));
  const shade = x.createLinearGradient(0, H - 220, 0, H);
  shade.addColorStop(0, 'rgba(0,0,0,0)'); shade.addColorStop(1, 'rgba(0,0,0,.65)');
  x.fillStyle = shade; x.fillRect(0, H - 220, W, 220);
  text(s.lines[i].text, W / 2, H - 50, 52, who.length === 1 ? who[0].color : '#fff');
  if (!who.length) return;
  // 이름은 사람마다 자기 색으로
  const all = who.length > 1 && who.length === g.members.length;
  const names = all ? [{ name: '다 함께', color: '#ffc53d' }] : who;
  x.font = `700 30px ${FONT}`;
  const gap = 18, ws = names.map(m => x.measureText(m.name).width);
  let px = W / 2 - (ws.reduce((a, b) => a + b, 0) + gap * (names.length - 1)) / 2;
  names.forEach((m, k) => { text(m.name, px + ws[k] / 2, H - 118, 30, m.color, 700); px += ws[k] + gap; });
}

export async function renderVideo(root, [gid]) {
  if (!gid) return groupPicker(root, '영상 만들기', 'video');
  const g = getGroup(gid), s = g && getSong(g.songId);
  if (!g || !s) { location.hash = '#/video'; return; }
  const loading = h('div', { class: 'card' }, '영상과 음원 읽는 중...', h('div', { class: 'spinner' }));
  root.append(topbar(`영상 만들기 · ${g.name}`, '#/video'), loading);
  const [mix, vid, { takes }] = await Promise.all([getFile(g.id, 'mix'), getFile(s.id, 'video'), groupTakes(g, s)]);
  if (!mix) {
    loading.replaceChildren('⚠ 합친 음원이 아직 없어요. ', h('a', { href: `#/mix/${g.id}` }, '음원 합치기부터 하기'));
    return;
  }
  const type = window.MediaRecorder && TYPES.find(t => MediaRecorder.isTypeSupported(t));
  const buf = await A.decodeBlob(mix);
  const dur = buf.duration;

  let video = null, vurl = null, outUrl = null;
  if (vid) {
    vurl = URL.createObjectURL(vid);
    video = h('video', { playsinline: true, preload: 'auto' });
    video.muted = true; video.src = vurl;
    await new Promise(r => { video.onloadeddata = r; video.onerror = r; });
    if (!video.videoWidth) video = null;
  }
  if (!loading.isConnected) { if (vurl) URL.revokeObjectURL(vurl); return; }   // 읽는 동안 다른 화면으로 나감
  loading.remove();

  const canvas = h('canvas', { width: W, height: H, class: 'vcanvas' });
  const x = canvas.getContext('2d', { alpha: false });
  const opt = { title: true };
  let run = null, P = 0, alive = true, startId = 0;
  const c = A.getCtx();
  const clock = makeClock(() => tick());
  const cur = () => (run ? run.from + c.currentTime - run.T0 : P);
  const paint = t => drawFrame(x, video, g, s, t, opt);

  // 영상 위치를 곡 시간에 맞추기
  function syncVideo(t) {
    if (!video) return;
    const want = t + (s.videoOffset || 0);
    if (want < 0 || want >= video.duration - 0.05) { if (!video.paused) video.pause(); return; }
    if (video.paused) video.play().catch(() => {});
    if (video.seeking) return;
    const d = video.currentTime - want;
    if (Math.abs(d) > 0.3) video.currentTime = want;
    video.playbackRate = Math.abs(d) < 0.03 ? 1 : Math.max(0.8, Math.min(1.2, 1 - d));
  }
  function seekVideo(t) {
    if (!video) return Promise.resolve();
    const want = Math.max(0, Math.min((video.duration || 0) - 0.05, t + (s.videoOffset || 0)));
    return new Promise(r => {
      const done = () => { clearTimeout(tm); video.removeEventListener('seeked', done); r(); };
      const tm = setTimeout(done, 3000);
      video.addEventListener('seeked', done);
      video.currentTime = want;
    });
  }

  const time = h('span', { class: 'mono' });
  const seek = h('input', { type: 'range', class: 'seek grow', min: '0', max: String(dur), step: '0.1', value: '0', oninput: () => go(+seek.value) });
  const playBtn = h('button', { class: 'btn', onclick: () => (run ? stop() : start(P, dur, false)) }, '▶ 미리보기');
  const status = h('div', { class: 'rec-msg' });
  const result = h('div');
  function show(t) { t = Math.max(0, t); time.textContent = `${fmt(t, 0)} / ${fmt(dur, 0)}`; seek.value = String(t); }
  async function go(t) {
    if (run && run.rec) return;
    if (run) { start(t, dur, false); return; }
    P = t; show(t); await seekVideo(t); if (!run && alive) paint(P);
  }

  async function start(from, to, record) {
    stop();
    const id = ++startId;
    busy(record);
    if (from >= dur - 0.2) from = 0;
    await c.resume();
    await seekVideo(from);
    if (!alive || id !== startId) return;
    const src = c.createBufferSource(); src.buffer = buf;
    src.connect(c.destination);
    const r = { from, to, src, rec: null, wake: null };
    paint(from);
    if (record) {
      const dest = c.createMediaStreamDestination();
      src.connect(dest);
      const stream = new MediaStream([...canvas.captureStream(30).getVideoTracks(), ...dest.stream.getAudioTracks()]);
      const chunks = [];
      r.rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 6e6, audioBitsPerSecond: 192000 });
      r.rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      r.rec.onerror = e => { r.cancelled = true; stop(); alert('영상을 만들지 못했어요: ' + (e.error && e.error.message || '녹화 오류')); };
      r.rec.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
        if (!r.cancelled && alive) finish(new Blob(chunks, { type: type.split(';')[0] }), to < dur);
      };
      r.rec.start(1000);
      // 만드는 동안 화면 꺼짐 방지
      if (navigator.wakeLock) navigator.wakeLock.request('screen').then(w => { if (run === r) r.wake = w; else w.release(); }).catch(() => {});
    }
    r.T0 = c.currentTime + 0.15;
    src.start(r.T0, from);
    run = r;
    playBtn.textContent = '■ 멈춤';
    clock.start();
  }
  function tick() {
    if (!run) return;
    const t = cur();
    if (t >= run.to) { stop(true); return; }
    if (c.state === 'running') { syncVideo(t); paint(t); show(t); }
    if (run.rec) status.textContent = `● 영상 만드는 중 ${Math.floor(Math.max(0, t - run.from) / (run.to - run.from) * 100)}% · 남은 시간 약 ${fmt(run.to - t, 0)} · 이 탭을 그대로 두세요`;
  }
  function stop(done) {
    startId++;
    clock.stop();
    const r = run;
    if (r) P = done === true ? 0 : Math.max(0, cur());
    run = null;
    if (video) video.pause();
    playBtn.textContent = '▶ 미리보기';
    if (r) {
      try { r.src.stop(); r.src.disconnect(); } catch (e) { /* 무시 */ }
      if (r.wake) r.wake.release().catch(() => {});
      if (r.rec && r.rec.state !== 'inactive') { if (done !== true) r.cancelled = true; r.rec.stop(); }
      show(P);
    }
    status.textContent = '';
    busy(false);
  }
  // 다른 탭으로 가면 화면이 멈추므로, 잠시 멈췄다가 돌아오면 이어서 만든다
  async function onVis() {
    const r = run;
    if (!r || !r.rec) return;
    if (document.hidden) {
      if (r.rec.state === 'recording') r.rec.pause();
      if (video) video.pause();
      await c.suspend();
    } else {
      await c.resume();
      if (run === r && r.rec.state === 'paused') { r.rec.resume(); toast('이어서 만들고 있어요'); }
    }
  }
  document.addEventListener('visibilitychange', onVis);

  function finish(blob, test) {
    const ext = type.startsWith('video/mp4') ? 'mp4' : 'webm';
    const name = `${safeName(g.name)}_${safeName(s.title)}${test ? '_시험' : ''}_${today()}.${ext}`;
    if (outUrl) URL.revokeObjectURL(outUrl);
    outUrl = URL.createObjectURL(blob);
    result.replaceChildren(
      h('p', {}, h('b', {}, '🎉 영상이 완성됐어요!'), ' 확인한 뒤 파일로 받으세요. 이 화면을 나가면 사라져요.'),
      h('video', { src: outUrl, controls: true, playsinline: true, class: 'vcanvas' }),
      h('button', { class: 'btn primary', onclick: () => download(blob, name) }, `⬇ 영상 파일 받기 (${(blob.size / 1048576).toFixed(1)}MB)`));
    result.scrollIntoView({ behavior: 'smooth' });
  }

  // 뮤비 시작점 맞추기
  const offInp = h('input', { type: 'number', step: '0.01', class: 'inp num', onchange: e => setOff(parseFloat(e.target.value) || 0) });
  function setOff(v) {
    s.videoOffset = Math.round(v * 1000) / 1000;
    offInp.value = s.videoOffset.toFixed(2); saveCfg();
    if (!run) go(P);
  }
  offInp.value = (s.videoOffset || 0).toFixed(2);
  const nudge = d => h('button', { class: 'btn tiny', onclick: () => setOff((s.videoOffset || 0) + d) }, (d > 0 ? '+' : '−') + Math.abs(d));
  const autoBtn = h('button', {
    class: 'btn small', onclick: async () => {
      const orig = await getFile(s.id, 'orig');
      if (!orig) { toast('원곡 파일이 있어야 자동으로 찾을 수 있어요'); return; }
      stop();
      autoBtn.disabled = true; toast('뮤비 소리와 원곡을 비교하는 중...', 15000);
      try {
        const o = await A.decodeBlob(orig), v = await A.decodeBlob(vid);
        await new Promise(r => setTimeout(r, 60));
        setOff(A.estimateOffset(o, v));
        toast(`${s.videoOffset.toFixed(2)}초로 맞췄어요. 미리보기로 확인하세요.`, 4000);
      } catch (e) { toast('이 영상의 소리를 읽을 수 없어요. 직접 맞춰 주세요.', 4000); }
      autoBtn.disabled = false;
    },
  }, '🔍 자동 찾기');

  const titleChk = h('input', { type: 'checkbox', checked: true, onchange: e => { opt.title = e.target.checked; if (!run) paint(P); } });
  const testBtn = h('button', { class: 'btn', onclick: () => start(0, Math.min(20, dur), true) }, '🧪 앞 20초만 시험');
  const makeBtn = h('button', { class: 'btn primary', onclick: () => start(0, dur, true) }, `🎬 전체 영상 만들기 (약 ${fmt(dur, 0)} 걸려요)`);
  const cancelBtn = h('button', { class: 'btn danger', hidden: true, onclick: () => stop() }, '■ 만들기 취소');
  const sync = h('fieldset', { class: 'plain' });
  function busy(b) {
    sync.disabled = seek.disabled = playBtn.disabled = titleChk.disabled = !!b;
    testBtn.hidden = makeBtn.hidden = !!b; cancelBtn.hidden = !b;
  }

  if (takes.some(t => t.rec.savedAt > ((g.mix && g.mix.madeAt) || 0))) {
    root.append(h('div', { class: 'card warn' }, '⚠ 음원을 합친 뒤에 새로 녹음한 파트가 있어요. ', h('a', { href: `#/mix/${g.id}` }, '음원 다시 합치기')));
  }
  sync.append(video
    ? h('div', {},
      h('p', { class: 'hint' }, '뮤비에서 노래가 시작되는 때를 원곡과 맞춰요. ', h('b', {}, '영상 시간 = 원곡 시간 + 값'), ' (뮤비 앞에 인트로가 있으면 +)'),
      h('div', { class: 'row wrap' }, h('label', { class: 'lbl' }, '값(초) ', offInp), nudge(-1), nudge(-0.1), nudge(0.1), nudge(1), autoBtn))
    : h('p', { class: 'warn' }, vid ? '이 뮤비 파일은 브라우저에서 열 수 없어요. MP4(H.264) 파일로 바꿔서 교사 설정에서 다시 불러오세요. 지금은 보라색 배경으로 만들어져요.' : '이 컴퓨터에 뮤비 파일이 없어서 보라색 배경에 자막만 나와요. 뮤비를 넣으려면 교사 설정에서 불러오세요.'));
  root.append(
    h('section', { class: 'card' },
      h('h2', {}, '1. 화면 확인하고 뮤비 맞추기'),
      canvas,
      h('div', { class: 'row' }, playBtn, time, seek),
      sync,
      h('label', { class: 'lbl' }, titleChk, ' 처음에 곡 이름과 조원 이름 보여 주기')),
    h('section', { class: 'card' },
      h('h2', {}, '2. 영상 만들기'),
      type
        ? h('div', {}, h('p', { class: 'hint' }, '노래를 처음부터 끝까지 틀면서 녹화해요. 만드는 동안 이 탭을 화면에 띄워 두세요. 다른 탭으로 가면 잠시 멈췄다가 돌아오면 이어서 해요.'),
          h('div', { class: 'row wrap' }, testBtn, makeBtn, cancelBtn), status, result)
        : h('p', { class: 'warn' }, '이 브라우저에서는 영상을 만들 수 없어요. 최신 크롬을 사용해 주세요.')));
  go(0);
  return () => {
    stop();
    alive = false;
    clock.close();
    document.removeEventListener('visibilitychange', onVis);
    if (c.state === 'suspended') c.resume();
    if (video) { video.removeAttribute('src'); video.load(); }
    if (vurl) URL.revokeObjectURL(vurl);
    if (outUrl) URL.revokeObjectURL(outUrl);
  };
}
