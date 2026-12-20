// 녹음 내보내기/불러오기: 학생 녹음(WAV)과 정보(manifest.json)를 ZIP 하나로 묶는다
import { h, toast, topbar, today, download, memberParts } from './util.js';
import { cfg, setCfg, flushCfg, song as getSong, group as getGroup, getRec, putRec, getRecs, recKey } from './store.js';
import { makeZip, readZip } from './zip.js';

const MANIFEST = 'manifest.json';
const safe = (s) => String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '').trim() || '이름없음';
const mb = (n) => `${(n / 1048576).toFixed(1)}MB`;

// 지금 파트 배정에서 이 녹음이 몇 번째 파트인지 (없으면 -1)
function partIndex(r) {
  const g = getGroup(r.gid), s = g && getSong(g.songId);
  return s ? memberParts(s, g, r.mid).findIndex(p => p.key === r.pkey) : -1;
}

export async function buildZip(recs) {
  const used = new Set(), files = [], list = [];
  for (const r of recs) {
    const { wav, ...info } = r;
    const g = getGroup(r.gid), m = g && g.members.find(x => x.id === r.mid);
    const i = partIndex(r);
    const base = [g ? g.name : r.groupName, m ? m.name : r.memberName, i >= 0 ? `파트${i + 1}` : `이전파트(${r.first + 1}-${r.last + 1}줄)`].map(safe).join('_');
    let file = `${base}.wav`;
    for (let n = 2; used.has(file); n++) file = `${base} (${n}).wav`;
    used.add(file);
    files.push({ name: file, blob: wav, time: r.savedAt });
    list.push({ ...info, file });
  }
  const manifest = { app: 'idol-rec-takes', version: 1, exportedAt: new Date().toISOString(), recs: list, config: { songs: cfg.songs, groups: cfg.groups } };
  files.push({ name: MANIFEST, blob: new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }) });
  return makeZip(files);
}

// 반환: { added, replaced, kept, unknown, configLoaded }
export async function importZip(blob) {
  const zip = await readZip(blob);
  // 폴더째 다시 압축한 경우도 있으니 앞의 폴더 이름까지 함께 찾는다
  const mf = [...zip.keys()].find(k => k === MANIFEST || k.endsWith('/' + MANIFEST));
  if (!mf) throw new Error('이 프로그램에서 내보낸 녹음 파일이 아니에요');
  const dir = mf.slice(0, -MANIFEST.length);
  const data = JSON.parse(new TextDecoder().decode(await zip.get(mf)()));
  if (data.app !== 'idol-rec-takes' || !Array.isArray(data.recs)) throw new Error('이 프로그램에서 내보낸 녹음 파일이 아니에요');

  // 저장하기 전에 모두 읽어서, 손상된 파일이면 아무것도 바꾸지 않는다
  const recs = [];
  for (const { file, ...info } of data.recs) {
    const read = zip.get(dir + file);
    if (!read) throw new Error(`ZIP 안에 ${file} 파일이 없어요`);
    recs.push({ ...info, wav: new Blob([await read()], { type: 'audio/wav' }) });
  }

  const res = { added: 0, replaced: 0, kept: 0, unknown: 0, configLoaded: false };
  if (!cfg.songs.length && !cfg.groups.length && data.config) {
    setCfg(data.config);
    await flushCfg();
    res.configLoaded = true;
  }
  for (const r of recs) {
    const key = recKey(r.gid, r.mid, r.pkey);
    const old = await getRec(key);
    if (old && (old.savedAt || 0) >= (r.savedAt || 0)) { res.kept++; continue; }
    await putRec(key, r);
    if (old) res.replaced++; else res.added++;
    if (partIndex(r) < 0) res.unknown++;
  }
  return res;
}

export async function renderTransfer(root) {
  root.append(topbar('녹음 내보내기/불러오기', '#/'));
  const recs = await getRecs();
  const sizeOf = (list) => list.reduce((n, r) => n + r.wav.size, 0);

  async function exportRecs(list, label, btn) {
    btn.disabled = true;
    toast('파일로 묶는 중...', 10000);
    try {
      download(await buildZip(list), `아이돌녹음_${safe(label)}_${today()}.zip`);
      toast(`녹음 ${list.length}개를 내보냈어요. 다운로드 폴더를 확인하세요.`, 4000);
    } catch (e) {
      console.error(e);
      alert('내보내지 못했어요: ' + (e && e.message || e));
    }
    btn.disabled = false;
  }
  const exportBtn = (list, label, text, cls) => {
    const b = h('button', { class: 'btn ' + cls, disabled: !list.length, onclick: () => exportRecs(list, label, b) }, text);
    return b;
  };

  // 조별 현황
  const rows = cfg.groups.map(g => {
    const s = getSong(g.songId);
    const mine = recs.filter(r => r.gid === g.id);
    const have = new Set(mine.map(r => recKey(r.gid, r.mid, r.pkey)));
    let total = 0, done = 0;
    const missing = [];
    for (const m of s ? g.members : []) {
      const parts = memberParts(s, g, m.id);
      const n = parts.filter(p => have.has(recKey(g.id, m.id, p.key))).length;
      total += parts.length; done += n;
      if (n < parts.length) missing.push(`${m.name} ${parts.length - n}개`);
    }
    return h('div', { class: 'file-row' },
      h('div', { class: 'grow' },
        h('b', {}, g.name),
        h('div', { class: 'hint' }, `녹음 ${done}/${total}` + (missing.length ? ` · 남은 파트: ${missing.join(', ')}` : total ? ' · ✓ 모두 녹음했어요' : ''))),
      exportBtn(mine, g.name, '이 조만', 'small'));
  });

  root.append(h('section', { class: 'card' },
    h('h2', {}, '⬇ 내보내기'),
    h('p', { class: 'hint' }, '이 브라우저에 저장된 녹음을 ZIP 파일 하나로 받아요. 안에는 "1조_이름_파트1.wav"처럼 이름 붙은 녹음이 들어 있어요. 내보내도 이 컴퓨터의 녹음은 지워지지 않아요.'),
    h('div', { class: 'row' }, exportBtn(recs, '전체', recs.length ? `전체 내보내기 (녹음 ${recs.length}개, ${mb(sizeOf(recs))})` : '아직 저장된 녹음이 없어요', 'primary')),
    rows));

  const inp = h('input', {
    type: 'file', accept: '.zip,application/zip', hidden: true, onchange: async (e) => {
      const f = e.target.files[0];
      e.target.value = '';
      if (!f) return;
      toast('불러오는 중...', 10000);
      try {
        const r = await importZip(f);
        toast('불러왔어요');
        alert([
          `새로 추가한 녹음 ${r.added}개`,
          r.replaced ? `더 최근 녹음으로 바꾼 파트 ${r.replaced}개` : '',
          r.kept ? `이미 같거나 더 최근 녹음이 있어 그대로 둔 파트 ${r.kept}개` : '',
          r.configLoaded ? '\n이 기기에 설정이 없어서 곡·조 설정도 함께 불러왔어요. 원곡과 MR 파일은 교사 설정에서 따로 불러와 주세요.' : '',
          r.unknown ? `\n⚠ 녹음 ${r.unknown}개는 이 기기의 조·파트 배정과 맞지 않아 화면에 보이지 않아요. 파트 배정을 바꾸기 전 녹음이거나, 녹음한 컴퓨터와 설정이 다른 경우예요.` : '',
        ].filter(Boolean).join('\n'));
      } catch (err) {
        console.error(err);
        toast('불러오지 못했어요');
        alert('불러오지 못했어요: ' + (err && err.message || err));
      }
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    },
  });
  root.append(h('section', { class: 'card' },
    h('h2', {}, '⬆ 불러오기'),
    h('p', { class: 'hint' }, '다른 컴퓨터나 휴대폰에서 내보낸 ZIP 파일을 그대로 고르세요. (압축을 풀지 않아도 돼요) 같은 파트의 녹음이 이미 있으면 더 최근에 녹음한 것을 남겨요.'),
    h('button', { class: 'btn', onclick: () => inp.click() }, 'ZIP 파일 불러오기'),
    inp));
}
