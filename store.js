// 설정(곡·조) 상태와 저장소 접근
import * as db from './db.js';

export const cfg = { version: 1, songs: [], groups: [] };

export function setCfg(c) {
  cfg.songs = Array.isArray(c && c.songs) ? c.songs : [];
  cfg.groups = Array.isArray(c && c.groups) ? c.groups : [];
  for (const s of cfg.songs) {
    s.lines = Array.isArray(s.lines) ? s.lines : [];
    s.offset = Number(s.offset) || 0;
    s.files = s.files || {};
  }
  for (const g of cfg.groups) {
    g.members = Array.isArray(g.members) ? g.members : [];
    g.assign = Array.isArray(g.assign) ? g.assign : [];
  }
}

export async function loadCfg() {
  setCfg(await db.get('kv', 'config'));
}

let saveTimer = null;
export function saveCfg() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushCfg, 250);
}
export function flushCfg() {
  clearTimeout(saveTimer);
  return db.put('kv', 'config', JSON.parse(JSON.stringify(cfg)));
}

export const song = (id) => cfg.songs.find(s => s.id === id);
export const group = (id) => cfg.groups.find(g => g.id === id);

// 음원/영상 파일
export const fileKey = (sid, kind) => `${sid}:${kind}`;
export const getFile = (sid, kind) => db.get('files', fileKey(sid, kind));
export const putFile = (sid, kind, blob) => db.put('files', fileKey(sid, kind), blob);
export const delFile = (sid, kind) => db.del('files', fileKey(sid, kind));
export async function fileKeys() { return new Set(await db.keys('files')); }

// 학생 녹음
export const recKey = (gid, mid, pkey) => `${gid}|${mid}|${pkey}`;
export const getRec = (key) => db.get('recs', key);
export const putRec = (key, rec) => db.put('recs', key, rec);
export const delRec = (key) => db.del('recs', key);
export const getRecs = () => db.getAll('recs');
export async function recKeys() { return new Set(await db.keys('recs')); }
