// 선택 화면: 조(곡) → 조원 → 파트 목록
import { h, fmt, topbar, memberParts } from './util.js';
import { cfg, song as getSong, group as getGroup, recKey, recKeys, fileKeys, fileKey } from './store.js';

function progress(g, s, rk, mid) {
  let total = 0, done = 0;
  for (const m of g.members) {
    if (mid && m.id !== mid) continue;
    for (const p of memberParts(s, g, m.id)) {
      total++;
      if (rk.has(recKey(g.id, m.id, p.key))) done++;
    }
  }
  return { total, done };
}

export async function renderSelect(root, [gid, mid]) {
  const [rk, fk] = await Promise.all([recKeys(), fileKeys()]);

  // 1) 조 목록
  if (!gid) {
    root.append(topbar('우리 조 고르기', '#/'));
    const list = h('div', { class: 'pick-list' });
    if (!cfg.groups.length) list.append(h('div', { class: 'card' }, '등록된 조가 없어요. 선생님이 "교사 설정"에서 조를 만들어야 해요.'));
    for (const g of cfg.groups) {
      const s = getSong(g.songId);
      const pr = s ? progress(g, s, rk) : { total: 0, done: 0 };
      list.append(h('a', { class: 'pick', href: `#/select/${g.id}` },
        h('div', { class: 'pick-main' }, g.name),
        h('div', { class: 'pick-sub' }, s ? `🎵 ${s.title}` : '곡 미지정'),
        h('div', { class: 'pick-badge' + (pr.total && pr.done === pr.total ? ' ok' : '') }, `${pr.done}/${pr.total}`)));
    }
    root.append(list);
    return;
  }

  const g = getGroup(gid);
  const s = g && getSong(g.songId);
  if (!g || !s) { location.hash = '#/select'; return; }

  const missing = ['orig', 'mr'].filter(k => !fk.has(fileKey(s.id, k)));
  const warn = missing.length ? h('div', { class: 'card warn' },
    `⚠ 이 기기에 ${missing.map(k => (k === 'orig' ? '원곡' : 'MR')).join(', ')} 파일이 없어요. `,
    h('a', { href: `#/setup/song/${s.id}` }, '교사 설정에서 불러오기')) : null;

  // 2) 조원 목록
  if (!mid) {
    root.append(topbar(`${g.name} · ${s.title}`, '#/select'));
    if (warn) root.append(warn);
    root.append(h('p', { class: 'center-hint' }, '내 이름을 누르세요'));
    const list = h('div', { class: 'pick-list' });
    for (const m of g.members) {
      const pr = progress(g, s, rk, m.id);
      list.append(h('a', { class: 'pick', href: `#/select/${g.id}/${m.id}` },
        h('div', { class: 'pick-main' }, h('span', { class: 'dot', style: { background: m.color } }), m.name),
        h('div', { class: 'pick-sub' }, pr.total ? `파트 ${pr.total}개` : '배정된 파트 없음'),
        h('div', { class: 'pick-badge' + (pr.total && pr.done === pr.total ? ' ok' : '') }, `${pr.done}/${pr.total}`)));
    }
    if (!g.members.length) list.append(h('div', { class: 'card' }, '조원이 없어요.'));
    root.append(list);
    return;
  }

  // 3) 파트 목록
  const m = g.members.find(x => x.id === mid);
  if (!m) { location.hash = `#/select/${gid}`; return; }
  root.append(topbar(`${m.name}의 파트`, `#/select/${g.id}`));
  if (warn) root.append(warn);
  const parts = memberParts(s, g, m.id);
  const pr = progress(g, s, rk, m.id);
  root.append(h('div', { class: 'member-head' },
    h('span', { class: 'dot big', style: { background: m.color } }),
    h('div', {}, h('div', { class: 'mh-name' }, m.name), h('div', { class: 'hint' }, `${g.name} · ${s.title} · 녹음 ${pr.done}/${pr.total}`))));

  const list = h('div', { class: 'part-list' });
  if (!parts.length) list.append(h('div', { class: 'card' }, '배정된 파트가 없어요.'));
  parts.forEach((p, i) => {
    const done = rk.has(recKey(g.id, m.id, p.key));
    const ok = p.start != null && p.end != null;
    const body = [
      h('div', { class: 'part-top' },
        h('b', {}, `파트 ${i + 1}`),
        h('span', { class: 'hint' }, ok ? `${fmt(p.start, 0)} ~ ${fmt(p.end, 0)}` : '타이밍 미입력'),
        h('span', { class: 'status ' + (done ? 'ok' : '') }, done ? '✓ 녹음 완료' : '○ 아직')),
      h('div', { class: 'part-lines' }, p.lines.map(l => h('div', {}, l.text))),
    ];
    list.append(ok
      ? h('a', { class: 'part' + (done ? ' done' : ''), href: `#/rec/${g.id}/${m.id}/${p.key}` }, body)
      : h('div', { class: 'part disabled' }, body));
  });
  root.append(list);
}
