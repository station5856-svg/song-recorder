// 공용 도우미

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') {
      if (typeof v === 'string') el.setAttribute('style', v);
      else for (const [sk, sv] of Object.entries(v)) {
        if (sk.startsWith('--')) el.style.setProperty(sk, sv); else el.style[sk] = sv;
      }
    }
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'selected' || k === 'disabled') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c.nodeType ? c : String(c));
  }
  return el;
}

export function fmt(t, digits = 1) {
  if (t == null || isNaN(t)) return '--:--';
  const neg = t < 0; t = Math.abs(t);
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  const ss = s.toFixed(digits).padStart(digits ? 3 + digits : 2, '0');
  return (neg ? '-' : '') + m + ':' + ss;
}

export const uid = () => Math.random().toString(36).slice(2, 9);
export const round2 = (v) => Math.round(v * 100) / 100;

export function toast(msg, ms = 2400) {
  let el = document.getElementById('toast');
  if (!el) { el = h('div', { id: 'toast' }); document.body.append(el); }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), ms);
}

export function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function topbar(title, backHref) {
  return h('header', { class: 'topbar' },
    backHref ? h('a', { class: 'back', href: backHref, 'aria-label': '뒤로' }, '‹') : null,
    h('h1', {}, title));
}

export function today() {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

export const PALETTE = ['#ff4d8d', '#4dabff', '#ffc53d', '#36cfc9', '#b37feb', '#ff7a45', '#73d13d', '#f759ab', '#69c0ff', '#ffd666'];

// 가사 줄 사이 간격이 이 값(초) 이하이면 한 파트로 묶어 한 번에 녹음
export const PART_GAP = 3;

// 조원 한 명의 파트(연속해서 부르는 줄 묶음) 목록
export function memberParts(song, group, mid) {
  const parts = [];
  let cur = null;
  song.lines.forEach((ln, i) => {
    const who = (group.assign && group.assign[i]) || [];
    if (!who.includes(mid)) { cur = null; return; }
    const prev = song.lines[i - 1];
    if (cur && cur.last === i - 1 && ln.start != null && prev && prev.end != null && ln.start - prev.end <= PART_GAP) {
      cur.last = i;
    } else {
      cur = { first: i, last: i };
      parts.push(cur);
    }
  });
  return parts.map(p => ({
    first: p.first,
    last: p.last,
    key: `${p.first}-${p.last}`,
    start: song.lines[p.first].start,
    end: song.lines[p.last].end,
    lines: song.lines.slice(p.first, p.last + 1),
  }));
}

export function singersLabel(group, ids) {
  if (!ids || !ids.length) return '';
  if (ids.length > 1 && ids.length >= group.members.length) return '전체';
  return group.members.filter(m => ids.includes(m.id)).map(m => m.name).join('·');
}

// 파일 이름에 쓸 수 없는 글자 빼기
export const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '').trim() || '이름없음';
