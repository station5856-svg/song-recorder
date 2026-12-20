// 오디오 엔진: AudioContext, 마이크 캡처(AudioWorklet), 디코딩, WAV 인코딩
import { getFile, song as getSong, saveCfg } from './store.js';

let ctx = null;
let ctxMadeAfterMic = false;
let mic = null;

export function getCtx() {
  if (!ctx || ctx.state === 'closed') {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC({ latencyHint: 'interactive' });
    ctxMadeAfterMic = !!mic;
  }
  return ctx;
}
export const peekCtx = () => ctx;

export function micLive() {
  return !!mic && mic.getAudioTracks().some(t => t.readyState === 'live');
}
export function isReady() {
  return micLive() && ctx && ctx.state === 'running' && capCtx === ctx;
}

export async function ensureMic() {
  if (micLive()) return mic;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('이 브라우저에서는 마이크를 쓸 수 없어요. (https 주소인지 확인하세요)');
  }
  try { if (navigator.audioSession) navigator.audioSession.type = 'play-and-record'; } catch (e) { /* 무시 */ }
  mic = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
  });
  // iOS: 마이크를 켜기 전에 만든 AudioContext는 샘플레이트가 어긋날 수 있어 새로 만든다
  if (ctx && !ctxMadeAfterMic) {
    try { await ctx.close(); } catch (e) { /* 무시 */ }
    ctx = null;
  }
  return mic;
}

export function releaseMic() {
  if (capNode) { try { capNode.disconnect(); capSrc.disconnect(); } catch (e) { /* 무시 */ } }
  capNode = null; capSrc = null; capCtx = null; capMic = null;
  if (mic) { mic.getTracks().forEach(t => t.stop()); mic = null; }
  try { if (navigator.audioSession) navigator.audioSession.type = 'auto'; } catch (e) { /* 무시 */ }
}

// ---- 마이크 캡처: 각 덩어리에 AudioContext 프레임 번호를 붙여 보내므로 재생과 정확히 맞출 수 있다
const WORKLET_SRC = `
class Cap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(2048); this.n = 0; this.f0 = 0; }
  flush() { if (this.n) { this.port.postMessage({ f: this.f0, d: this.buf.slice(0, this.n) }); this.n = 0; } }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) { this.flush(); return true; }
    if (this.n && currentFrame !== this.f0 + this.n) this.flush();
    if (this.n === 0) this.f0 = currentFrame;
    this.buf.set(ch, this.n); this.n += ch.length;
    if (this.n + 128 > this.buf.length) this.flush();
    return true;
  }
}
registerProcessor('cap', Cap);
`;
let capNode = null, capSrc = null, capCtx = null, capMic = null;
const capListeners = new Set();

export async function startCapture() {
  const c = getCtx();
  if (capCtx === c && capMic === mic && capNode) return;
  if (!c.audioWorklet) throw new Error('이 브라우저는 녹음 기능(AudioWorklet)을 지원하지 않아요. 크롬/사파리를 최신으로 업데이트하세요.');
  if (capNode) { try { capNode.disconnect(); capSrc.disconnect(); } catch (e) { /* 무시 */ } }
  if (c._capLoaded !== true) {
    const url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'application/javascript' }));
    await c.audioWorklet.addModule(url);
    c._capLoaded = true;
  }
  capSrc = c.createMediaStreamSource(mic);
  capNode = new AudioWorkletNode(c, 'cap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
  const mute = c.createGain(); mute.gain.value = 0;
  capSrc.connect(capNode).connect(mute).connect(c.destination);
  capNode.port.onmessage = (e) => capListeners.forEach(fn => fn(e.data));
  capCtx = c; capMic = mic;
}
export function onCapture(fn) { capListeners.add(fn); return () => capListeners.delete(fn); }

// ---- 디코딩/자르기
export async function decodeBlob(blob) {
  const ab = await blob.arrayBuffer();
  const c = getCtx();
  return await new Promise((resolve, reject) => {
    const p = c.decodeAudioData(ab, resolve, (e) => reject(e || new Error('음원 파일을 읽을 수 없어요')));
    if (p && p.catch) p.catch(reject);
  });
}

// t0~t1(초) 구간을 잘라 새 버퍼로. 범위 밖은 무음.
export function sliceBuffer(buf, t0, t1) {
  const sr = buf.sampleRate;
  const len = Math.max(1, Math.round((t1 - t0) * sr));
  const out = getCtx().createBuffer(buf.numberOfChannels, len, sr);
  const s0 = Math.round(t0 * sr);
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const src = buf.getChannelData(ch), dst = out.getChannelData(ch);
    const a = Math.max(0, s0), b = Math.min(src.length, s0 + len);
    if (b > a) dst.set(src.subarray(a, b), a - s0);
  }
  return out;
}

// 휴대폰 메모리 절약: 전체 곡을 한 번 디코딩해 필요한 구간만 남기고 버린다
const segCache = new Map();
export function clearSegCache(songId) {
  for (const k of [...segCache.keys()]) if (!songId || k.startsWith(songId + ':')) segCache.delete(k);
}
// ranges: [{a,b}] 곡(원곡) 기준 시간. MR은 오프셋을 더해 자른다.
export async function getSegments(song, kind, ranges) {
  const off = kind === 'mr' ? (song.offset || 0) : 0;
  const key = (r) => `${song.id}:${kind}:${off}:${r.a.toFixed(3)}:${r.b.toFixed(3)}`;
  const missing = ranges.filter(r => !segCache.has(key(r)));
  if (missing.length) {
    if (segCache.size > 60) segCache.clear();
    const blob = await getFile(song.id, kind);
    if (!blob) throw new Error(kind === 'mr' ? '이 기기에 MR 파일이 없어요. 교사 설정에서 불러와 주세요.' : '이 기기에 원곡 파일이 없어요. 교사 설정에서 불러와 주세요.');
    let full = await decodeBlob(blob);
    if (kind === 'orig' && !song.duration) { const s = getSong(song.id); if (s) { s.duration = full.duration; saveCfg(); } }
    for (const r of missing) segCache.set(key(r), sliceBuffer(full, r.a + off, r.b + off));
    full = null;
  }
  return ranges.map(r => segCache.get(key(r)));
}

export function floatToBuffer(data, sr) {
  const b = getCtx().createBuffer(1, Math.max(1, data.length), sr);
  b.getChannelData(0).set(data);
  return b;
}

export function peakOf(data) {
  let p = 0;
  for (let i = 0; i < data.length; i++) { const v = data[i] < 0 ? -data[i] : data[i]; if (v > p) p = v; }
  return p;
}

// 16bit PCM WAV (채널 배열)
export function encodeWav(channels, sr) {
  if (!Array.isArray(channels)) channels = [channels];
  const nch = channels.length, n = channels[0].length;
  const buf = new ArrayBuffer(44 + n * 2 * nch);
  const v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2 * nch, true); w(8, 'WAVE');
  w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nch, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2 * nch, true); v.setUint16(32, 2 * nch, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * 2 * nch, true);
  let o = 44;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < nch; c++, o += 2) {
      const s = Math.max(-1, Math.min(1, channels[c][i]));
      v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
  }
  return new Blob([buf], { type: 'audio/wav' });
}

// 미디어 길이(초)
export function mediaDuration(blob, isVideo) {
  return new Promise((resolve) => {
    const el = document.createElement(isVideo ? 'video' : 'audio');
    const url = URL.createObjectURL(blob);
    const done = (v) => { URL.revokeObjectURL(url); resolve(v); };
    el.preload = 'metadata';
    el.onloadedmetadata = () => done(isFinite(el.duration) ? el.duration : null);
    el.onerror = () => done(null);
    el.src = url;
  });
}

// ---- 원곡/MR 시작점 자동 찾기 (소리 시작(onset) 패턴 상호상관)
function onsetEnv(buf, maxSec) {
  const sr = buf.sampleRate, hop = Math.round(sr / 100);
  const n = Math.min(buf.length, Math.floor(maxSec * sr));
  const frames = Math.floor(n / hop);
  const chs = []; for (let i = 0; i < buf.numberOfChannels; i++) chs.push(buf.getChannelData(i));
  const e = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let s = 0;
    for (let i = f * hop, end = i + hop; i < end; i += 2) {
      let v = 0; for (const c of chs) v += c[i];
      s += v * v;
    }
    e[f] = Math.log(1e-6 + s);
  }
  const o = new Float32Array(frames);
  let m = 0;
  for (let f = 1; f < frames; f++) { o[f] = Math.max(0, e[f] - e[f - 1]); m += o[f]; }
  m /= frames || 1;
  for (let f = 0; f < frames; f++) o[f] -= m;
  return o;
}
// 반환: MR시간 = 원곡시간 + offset 인 offset(초)
export function estimateOffset(origBuf, mrBuf) {
  const A = onsetEnv(origBuf, 90), B = onsetEnv(mrBuf, 90);
  const maxLag = 3000;
  let best = -Infinity, bestLag = 0;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    const k0 = Math.max(0, -lag), k1 = Math.min(A.length, B.length - lag);
    let s = 0;
    for (let k = k0; k < k1; k++) s += A[k] * B[k + lag];
    if (s > best) { best = s; bestLag = lag; }
  }
  return bestLag / 100;
}
